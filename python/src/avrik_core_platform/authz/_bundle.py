"""An org's bundle with its lookups built, once per bundle version (ported from go/authz/bundle.go).

Fields the SDK doesn't know are ignored, and a bundle from an older console without the newer declarations is used
without the checks that need them (research R7).
"""

from __future__ import annotations

import threading
from collections import OrderedDict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, cast


class BundleError(ValueError):
    pass


def parse_time(value: object, what: str) -> datetime | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise BundleError(f"{what} isn't a valid time")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise BundleError(f"{what} isn't a valid time") from None
    if parsed.tzinfo is None:
        raise BundleError(f"{what} has no time zone")
    return parsed


@dataclass(frozen=True)
class LicensingTerms:
    """A module's indexed licensing: None times mean no end, and None seats mean no seat limit."""

    read_only_at: datetime | None
    locked_at: datetime | None
    seats: frozenset[str] | None
    over_limit_apps: frozenset[str]


@dataclass(frozen=True)
class PolicyLabel:
    kind: str
    permission_set_id: str
    permission_set: str
    rule: str


def _strings(value: object) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item for item in cast(list[object], value) if isinstance(item, str)]


def _string_lists(value: object) -> dict[str, list[str]]:
    if not isinstance(value, dict):
        return {}
    return {str(key): _strings(items) for key, items in cast(dict[object, object], value).items()}


def _mapping(value: object) -> dict[str, Any]:
    return cast(dict[str, Any], value) if isinstance(value, dict) else {}


class Snapshot:
    """A parsed bundle. Policy text stays text: the engine parses the slices it needs, once each (research R6)."""

    def __init__(self, bundle: Mapping[str, Any]) -> None:
        if bundle.get("format") != 1:
            raise BundleError(f"unsupported bundle format {bundle.get('format')!r}")
        org = bundle.get("org")
        if not isinstance(org, str) or not org:
            raise BundleError("the bundle has no org")
        self.org = org
        # Parsed policy slices for this version (_engine.policy_set), most recently used last.
        self.slice_cache: OrderedDict[tuple[str, ...], Any] = OrderedDict()
        self.slice_lock = threading.Lock()
        self.version = str(bundle.get("version") or "")
        policies = _mapping(bundle.get("policies"))
        self.policies: dict[str, str] = {str(k): v for k, v in policies.items() if isinstance(v, str)}
        self.system = _strings(bundle.get("system"))
        self.guardrails: list[tuple[str, bool, frozenset[str]]] = []
        for guardrail in bundle.get("guardrails") or []:
            entry = _mapping(guardrail)
            apps = entry.get("apps")
            self.guardrails.append((str(entry.get("policy") or ""), apps == "all", frozenset(_strings(apps))))
        self.permission_sets = _string_lists(bundle.get("permissionSets"))
        self.roles = _string_lists(bundle.get("roles"))
        self.assignments: list[dict[str, Any]] = [_mapping(a) for a in bundle.get("assignments") or []]
        # Positions of each holder's assignments, so a check reads only its own (in bundle order).
        self.assignments_by_holder: dict[tuple[str, str], list[int]] = {}
        for position, assignment in enumerate(self.assignments):
            for kind, key in (("user", "user"), ("service_account", "serviceAccount"), ("team", "team")):
                holder = assignment.get(key)
                if isinstance(holder, str) and holder:
                    self.assignments_by_holder.setdefault((kind, holder), []).append(position)
        teams = _string_lists(bundle.get("teams"))
        self.teams_by_user: dict[str, list[str]] = {}
        for team, members in teams.items():
            for user in members:
                self.teams_by_user.setdefault(user, []).append(team)
        self.apps = frozenset(_strings(bundle.get("apps")))
        self.app_modules = {app: frozenset(mods) for app, mods in _string_lists(bundle.get("appModules")).items()}
        paid = bundle.get("paidModules")
        self.paid_modules: frozenset[str] | None = frozenset(_strings(paid)) if paid is not None else None
        # An extension's actions that need a licensed feature: action id to (feature, use).
        self.extension_actions: dict[str, tuple[str, str]] = {}
        for action_id, raw in _mapping(bundle.get("extensionActions")).items():
            extension = _mapping(raw)
            feature = extension.get("feature")
            if isinstance(feature, str) and feature:
                self.extension_actions[str(action_id)] = (feature, str(extension.get("use") or "change"))
        self.entitlements: dict[str, datetime | None] = {
            str(module): parse_time(expires, f"the entitlement for {module}")
            for module, expires in _mapping(bundle.get("entitlements")).items()
        }
        self.licensing: dict[str, LicensingTerms] = {}
        for module, raw in _mapping(bundle.get("licensing")).items():
            terms = _mapping(raw)
            seats = terms.get("seats")
            self.licensing[str(module)] = LicensingTerms(
                read_only_at=parse_time(terms.get("readOnlyAt"), f"{module} readOnlyAt"),
                locked_at=parse_time(terms.get("lockedAt"), f"{module} lockedAt"),
                seats=frozenset(_strings(seats)) if seats is not None else None,
                over_limit_apps=frozenset(_strings(terms.get("overLimitApps"))),
            )
        self.license_keys: tuple[str, ...] = tuple(_strings(bundle.get("licenseKeys")))
        self.licensing_refresh_at = parse_time(bundle.get("licensingRefreshAt"), "licensingRefreshAt")
        disabled = _mapping(bundle.get("disabled"))
        self.disabled_users = frozenset(_strings(disabled.get("users")))
        self.disabled_apps = frozenset(_strings(disabled.get("apps")))
        self.disabled_teams = frozenset(_strings(disabled.get("teams")))
        self.disabled_service_accounts = frozenset(_strings(disabled.get("serviceAccounts")))
        self.action_parents: dict[str, list[str]] = {}
        self.action_levels: dict[str, str] = {}
        self.action_types: dict[str, frozenset[str]] = {}
        for raw in bundle.get("actions") or []:
            action = _mapping(raw)
            action_id = action.get("id")
            if not isinstance(action_id, str):
                continue
            self.action_parents[action_id] = _strings(action.get("parents"))
            level = action.get("level")
            if isinstance(level, str) and level:
                self.action_levels[action_id] = level
            applies = _strings(action.get("appliesTo"))
            if applies:
                self.action_types[action_id] = frozenset(applies)
        self.resource_types: dict[str, str] = {
            str(k): v for k, v in _mapping(bundle.get("resourceTypes")).items() if isinstance(v, str)
        }
        # The attributes every check on a resource type must pass. Absent when no module declares one.
        self.required_attributes: dict[str, tuple[str, ...]] = {
            str(k): tuple(_strings(v)) for k, v in _mapping(bundle.get("requiredAttributes")).items()
        }
        # Module events (feature 011): each declared event's resource types. An older console's bundle has none, so
        # every event is undeclared and refused.
        self.events: dict[str, tuple[str, ...]] = {}
        for raw in bundle.get("events") or []:
            event = _mapping(raw)
            event_id = event.get("id")
            if isinstance(event_id, str) and event_id:
                self.events[event_id] = tuple(_strings(event.get("resourceTypes")))
        labels = _mapping(bundle.get("labels"))
        self.policy_labels: dict[str, PolicyLabel] = {}
        for policy_id, raw in _mapping(labels.get("policies")).items():
            label = _mapping(raw)
            self.policy_labels[str(policy_id)] = PolicyLabel(
                kind=str(label.get("kind") or ""),
                permission_set_id=str(label.get("permissionSetId") or ""),
                permission_set=str(label.get("permissionSet") or ""),
                rule=str(label.get("rule") or ""),
            )
        self.role_labels: dict[str, str] = {
            str(k): v for k, v in _mapping(labels.get("roles")).items() if isinstance(v, str)
        }

    def input_problem(
        self,
        action: str,
        resource_type: str,
        app_id: str,
        attributes: Mapping[str, str] | None = None,
        resource_id: str = "",
    ) -> str:
        """What the console refuses before deciding (src/server/authz/access.ts), or "".

        An action no module declares, a resource type none declares, an App-scoped resource without its App, or an
        action on a type it doesn't apply to: each is denied as not found. A bundle from an older console has no
        declarations to check against.
        """
        if self.action_types:
            types = self.action_types.get(action)
            if types is None:
                return "unknown-action"
            if resource_type not in types:
                return "action-not-for-type"
        if self.resource_types and resource_type not in ("platform::Org", "platform::App"):
            scope = self.resource_types.get(resource_type)
            if scope is None:
                return "unknown-resource-type"
            if scope == "app" and not app_id:
                return "app-required"
        # A resource with id "*" is the console's page probe, asked without attributes; the rule doesn't apply to it.
        passed = attributes or {}
        if resource_id != "*" and any(name not in passed for name in self.required_attributes.get(resource_type, ())):
            return "attribute-required"
        return ""

    def guardrails_for(self, app: str) -> Sequence[str]:
        return [policy for policy, everywhere, apps in self.guardrails if everywhere or (app and app in apps)]
