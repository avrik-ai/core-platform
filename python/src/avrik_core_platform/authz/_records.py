"""Decision records: the console's ``BackendDecisionRecord``, byte for byte as ``go/authz/audit.go`` writes it.

A record the console would refuse can never be stored, so ``problem()`` is checked before anything is written and
the decision denies (FR-016).
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

MAX_ERROR_BYTES = 2000

_UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
_ACTION = re.compile(r"^[a-z][a-z0-9-]*:[a-z0-9:*-]+$")
_RESOURCE_TYPE = re.compile(r"^[a-z][a-z0-9_]*::[A-Z][A-Za-z0-9]*$")


@dataclass(frozen=True)
class DecisionItem:
    """One resource's decision within a batch."""

    resource_type: str
    resource_id: str
    allowed: bool
    policies: tuple[str, ...] = ()
    error: str = ""


@dataclass(frozen=True)
class DecisionRecord:
    """One decision, or one batch from ``filter``, as ``POST /authz/decisions`` takes it.

    ``id`` is a UUIDv7 made when the record is created; the console stores each id once, so resending is harmless.
    For a batch, ``resource_id`` is empty, ``allowed`` is true only when every item was, and ``policies`` holds every
    item's policies once each.
    """

    id: str
    org_id: str
    at: datetime
    principal_type: str
    principal_id: str
    action: str
    resource_type: str
    resource_id: str
    allowed: bool
    app_id: str = ""
    policies: tuple[str, ...] = ()
    error: str = ""
    items: tuple[DecisionItem, ...] = ()

    def problem(self) -> str:
        """Why the console would refuse this record, or "" (specs/004-authorization/contracts/http.md)."""

        def id_ok(value: str) -> bool:
            return value != "" and len(value.encode()) <= 200

        if not _UUID.match(self.org_id):
            return "the org id isn't a UUID"
        if self.app_id and not _UUID.match(self.app_id):
            return "the App id isn't a UUID"
        if self.principal_type not in ("user", "service_account"):
            return "the principal must be a user or a service account"
        if not _UUID.match(self.principal_id):
            return "the principal id isn't a UUID"
        if len(self.action.encode()) > 200 or not _ACTION.match(self.action):
            return f"{_go_quote(self.action)} isn't an action id"
        if not _RESOURCE_TYPE.match(self.resource_type):
            return f"{_go_quote(self.resource_type)} isn't a resource type"
        if not self.items and not id_ok(self.resource_id):
            return "the resource id must be 1 to 200 characters"
        if len(self.items) > 200:
            return "a batch has at most 200 items"
        for item in self.items:
            if item.resource_type != self.resource_type:
                return "every item in a batch must have the batch's resource type"
            if not id_ok(item.resource_id):
                return "each item's resource id must be 1 to 200 characters"
        return ""

    def wire(self) -> dict[str, Any]:
        """The record as JSON, with Go's field order."""
        out: dict[str, Any] = {
            "id": self.id,
            "org": self.org_id,
            "app": self.app_id or None,
            "at": rfc3339(self.at),
            "principal": {"type": self.principal_type, "id": self.principal_id},
            "action": self.action,
            "resource": {"type": self.resource_type},
            "decision": "allow" if self.allowed else "deny",
            "policies": list(self.policies),
        }
        if self.error:
            out["error"] = error_text(self.error)
        if not self.items:
            if self.resource_id:
                out["resource"]["id"] = self.resource_id
            return out
        items: list[dict[str, Any]] = []
        for item in self.items:
            entry: dict[str, Any] = {
                "resource": {"type": item.resource_type, "id": item.resource_id},
                "decision": "allow" if item.allowed else "deny",
                "policies": list(item.policies),
            }
            if item.error:
                entry["error"] = error_text(item.error)
            items.append(entry)
        out["items"] = items
        return out

    def to_json(self) -> str:
        """The spool line, without its newline: the same bytes Go's ``json.Marshal`` writes."""
        return go_json(self.wire())


def error_text(text: str) -> str:
    """Error text cut to the console's 2,000-byte limit, on a character boundary: shortened, not refused."""
    encoded = text.encode()
    if len(encoded) <= MAX_ERROR_BYTES:
        return text
    return encoded[:MAX_ERROR_BYTES].decode(errors="ignore")


def rfc3339(at: datetime) -> str:
    """Go's ``time.RFC3339Nano`` in UTC: trailing zeros of the fraction dropped, and ``Z``."""
    utc = at.astimezone(UTC) if at.tzinfo else at.replace(tzinfo=UTC)
    text = utc.strftime("%Y-%m-%dT%H:%M:%S")
    if utc.microsecond:
        text += "." + f"{utc.microsecond:06d}".rstrip("0")
    return text + "Z"


_GO_ESCAPES = {"<": "\\u003c", ">": "\\u003e", "&": "\\u0026", " ": "\\u2028", " ": "\\u2029"}
_GO_ESCAPE_PATTERN = re.compile("[<>&  ]")


def go_json(value: Any) -> str:
    """JSON as Go's ``encoding/json`` writes it: compact, UTF-8, with <, >, & and U+2028/9 escaped."""
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return _GO_ESCAPE_PATTERN.sub(lambda match: _GO_ESCAPES[match.group(0)], text)


def _go_quote(value: str) -> str:
    """Go's ``%q`` for the printable strings these messages hold."""
    return json.dumps(value, ensure_ascii=False)
