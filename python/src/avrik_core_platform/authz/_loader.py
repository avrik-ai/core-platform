"""The loader (specs/004-authorization/data-model.md, "Entity model"), ported line by line from go/authz/loader.go.

It must follow the TypeScript loader in src/server/authz/loader.ts step by step; the shared fixtures prove they agree.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from ._bundle import Snapshot


@dataclass(frozen=True)
class Principal:
    type: str  # "user" or "service_account"
    id: str


@dataclass(frozen=True)
class Located:
    cedar_type: str
    id: str
    app_id: str = ""  # "" for org-level resources
    attributes: Mapping[str, str] = field(default_factory=lambda: {})
    tags: Mapping[str, str] = field(default_factory=lambda: {})
    created_by: str = ""


@dataclass(frozen=True)
class LoadInput:
    principal: Principal
    action: str
    resource: Located
    credential_app: str = ""
    request_app: str = ""
    now: datetime | None = None


@dataclass(frozen=True)
class Holding:
    role: str
    team: str  # "" when held directly
    app: str


def location_problem(s: Snapshot, i: LoadInput) -> str:
    """Loader step 1: anything outside the org, a removed App, or another App than the request's or the credential's."""
    app = i.resource.app_id
    if app and (app not in s.apps or app in s.disabled_apps):
        return "app-not-in-org"
    if i.request_app and app and app != i.request_app:
        return "other-app"
    if i.credential_app and app != i.credential_app:
        return "outside-credential-app"
    return ""


def module_problem(s: Snapshot, i: LoadInput) -> str:
    """The module gates (src/server/authz/loader.ts).

    Entitlement (features 007 and 009): a paid module's action is not found when the org has no license or it's
    locked; from the read-only stage only reading actions are allowed; a user needs a seat when the module has a seat
    limit; and an App over a lowered App limit is refused. Enablement (feature 005): a module's action on a resource
    in an App where the module isn't on is not found. Platform actions aren't gated.
    """
    now = i.now or datetime.now(UTC)
    # An extension's action is gated by its licensed feature, as the console gates it: without the license, what the
    # feature set up stays readable and removable, and only changing it is refused.
    extension = s.extension_actions.get(i.action)
    if extension is not None:
        return _feature_problem(s, extension[0], extension[1], now)
    module, found, _ = i.action.partition(":")
    if not found or module in ("platform", ""):
        return ""
    if s.paid_modules is not None and module in s.paid_modules:
        if module not in s.entitlements:
            return "module-not-entitled"
        expires = s.entitlements[module]
        terms = s.licensing.get(module)
        if terms is not None:
            if terms.locked_at is not None and now >= terms.locked_at:
                return "module-not-entitled"
            if terms.read_only_at is not None and now >= terms.read_only_at and s.action_levels.get(i.action) != "read":
                return "module-read-only"
            if terms.seats is not None and i.principal.type == "user" and i.principal.id not in terms.seats:
                return "module-no-seat"
            if i.resource.app_id and i.resource.app_id in terms.over_limit_apps:
                return "module-over-limit"
        elif expires is not None and expires <= now:
            # A bundle from before feature 009: 007's rule.
            return "module-not-entitled"
    app = i.resource.app_id
    if not app:
        return ""
    if module in s.app_modules.get(app, frozenset()):
        return ""
    return "module-off"


def _feature_problem(s: Snapshot, feature: str, use: str, now: datetime) -> str:
    """The license refusal for an extension's action, or "". Reading and removing always work."""
    if use != "change" or s.paid_modules is None:
        return ""
    if feature not in s.entitlements:
        return "module-not-entitled"
    terms = s.licensing.get(feature)
    if terms is not None:
        if terms.locked_at is not None and now >= terms.locked_at:
            return "module-not-entitled"
        if terms.read_only_at is not None and now >= terms.read_only_at:
            return "module-read-only"
    return ""


def holdings(s: Snapshot, p: Principal, app: str) -> tuple[list[Holding], list[str]]:
    """Loader steps 2 to 4: the roles that apply to the principal where the resource is."""
    if p.type == "user" and p.id in s.disabled_users:
        return [], []
    if p.type == "service_account" and p.id in s.disabled_service_accounts:
        return [], []
    teams: list[str] = []
    if p.type == "user":
        teams = [team for team in s.teams_by_user.get(p.id, []) if team not in s.disabled_teams]
    is_team = set(teams)
    positions = list(s.assignments_by_holder.get((p.type, p.id), []))
    for team in teams:
        positions.extend(s.assignments_by_holder.get(("team", team), []))
    out: list[Holding] = []
    for position in sorted(set(positions)):
        a = s.assignments[position]
        role = a.get("role")
        if not isinstance(role, str) or role not in s.roles:
            continue
        assigned_app = ""
        if a.get("app") is not None:
            assigned_app = str(a["app"])
            if assigned_app != app or assigned_app in s.disabled_apps:
                continue
        if (p.type == "user" and a.get("user") == p.id) or (
            p.type == "service_account" and a.get("serviceAccount") == p.id
        ):
            out.append(Holding(role, "", assigned_app))
        elif a.get("team") and a.get("team") in is_team:
            out.append(Holding(role, str(a["team"]), assigned_app))
    return out, teams


def uid(kind: str, id_: str) -> dict[str, str]:
    return {"type": kind, "id": id_}


def _entity(kind: str, id_: str, parents: list[dict[str, str]] | None = None) -> dict[str, Any]:
    return {"uid": uid(kind, id_), "attrs": {}, "parents": parents or []}


@dataclass
class Loaded:
    """One App's part of a request: what every resource in that App shares."""

    principal: dict[str, str]
    action: dict[str, str]
    context: dict[str, Any]
    entities: list[dict[str, Any]]
    policy_ids: tuple[str, ...]
    holdings: list[Holding]
    org: dict[str, str]


def load_base(s: Snapshot, i: LoadInput) -> Loaded:
    """Loader steps 5 to 8 without the resource: entities, context and the policy slice."""
    held, teams = holdings(s, i.principal, i.resource.app_id)
    direct: list[str] = []
    team_roles: dict[str, list[str]] = {}
    roles: list[str] = []
    for h in held:
        if h.role not in roles:
            roles.append(h.role)
        if not h.team:
            if h.role not in direct:
                direct.append(h.role)
        else:
            held_by_team = team_roles.setdefault(h.team, [])
            if h.role not in held_by_team:
                held_by_team.append(h.role)
    entities: list[dict[str, Any]] = []
    principal_type = "platform::ServiceAccount" if i.principal.type == "service_account" else "platform::User"
    parents = [uid("platform::Team", team) for team in teams] + [uid("platform::Role", role) for role in direct]
    entities.append(_entity(principal_type, i.principal.id, parents))
    for team in teams:
        entities.append(_entity("platform::Team", team, [uid("platform::Role", r) for r in team_roles.get(team, [])]))
    sets: list[str] = []
    for role in roles:
        role_sets = s.roles.get(role, [])
        for permission_set in role_sets:
            if permission_set not in sets:
                sets.append(permission_set)
        entities.append(_entity("platform::Role", role, [uid("platform::PermissionSet", p) for p in role_sets]))
    for permission_set in sets:
        entities.append(_entity("platform::PermissionSet", permission_set))
    org = uid("platform::Org", s.org)
    entities.append(_entity("platform::Org", s.org))
    app = i.resource.app_id
    if app:
        entities.append(_entity("platform::App", app, [org]))
    if i.credential_app and i.credential_app != app:
        entities.append(_entity("platform::App", i.credential_app, [org]))
    queue = [i.action]
    seen: set[str] = set()
    while queue:
        current = queue.pop(0)
        if current in seen:
            continue
        seen.add(current)
        action_parents = s.action_parents.get(current, [])
        entities.append(_entity("platform::Action", current, [uid("platform::Action", p) for p in action_parents]))
        queue.extend(action_parents)
    context: dict[str, Any] = {"org": {"__entity": org}}
    if i.credential_app:
        context["credentialApp"] = {"__entity": uid("platform::App", i.credential_app)}
    ids: dict[str, None] = {}
    for policy_id in s.system:
        ids[policy_id] = None
    for policy_id in s.guardrails_for(app):
        ids[policy_id] = None
    for permission_set in sets:
        for policy_id in s.permission_sets.get(permission_set, []):
            ids[policy_id] = None
    return Loaded(
        principal=uid(principal_type, i.principal.id),
        action=uid("platform::Action", i.action),
        context=context,
        entities=entities,
        policy_ids=tuple(policy_id for policy_id in ids if policy_id in s.policies),
        holdings=held,
        org=org,
    )


def resource_entity(s: Snapshot, r: Located, org: dict[str, str]) -> tuple[dict[str, str], dict[str, Any] | None]:
    """The resource's uid, and its entity when it isn't the org or an App (those are already there)."""
    if r.cedar_type == "platform::Org":
        return org, None
    if r.cedar_type == "platform::App":
        return uid("platform::App", r.id), None
    attrs: dict[str, Any] = dict(r.attributes)
    if r.created_by:
        attrs["createdBy"] = {"__entity": uid("platform::User", r.created_by)}
    parent = uid("platform::App", r.app_id) if r.app_id else org
    resource_uid = uid(r.cedar_type, r.id)
    return resource_uid, {"uid": resource_uid, "attrs": attrs, "parents": [parent], "tags": dict(r.tags)}
