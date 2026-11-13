"""Verify license keys offline for paid modules (FR-024, FR-025, research R12), ported from go/licensing.

    check = verify(key, module="compliance", org_id=org)
    if not check.licensed:
        ...  # check.reason: malformed, unknown-signer, invalid-signature, wrong-scope, not-yet-valid, ended or
             # module-not-covered

The checks run in the order of specs/009-licensing-paid-modules/contracts/license-key.md, and the first failure is
the reason. It's pure: no network and no I/O. Keys signed with test keys verify only when the caller passes those
keys in ``test_keys``; they're never read from the environment.
"""

from __future__ import annotations

import base64
import binascii
import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from importlib.resources import files
from typing import Any, cast

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

__all__ = [
    "AVRIK_KEYS",
    "CLOCK_TOLERANCE",
    "DEFAULT_GRACE_DAYS",
    "DEFAULT_READ_ONLY_DAYS",
    "LICENSE_TYPE",
    "Check",
    "Limits",
    "stage_of",
    "verify",
]

LICENSE_TYPE = "avrik-license+jwt"
CLOCK_TOLERANCE = timedelta(minutes=5)
DEFAULT_GRACE_DAYS = 14
DEFAULT_READ_ONLY_DAYS = 30
WARNING_DAYS = 30
MAX_STAGE_DAYS = 365
_MAX_INT32 = 2**31 - 1

_FORBIDDEN_HEADERS = ("crit", "jku", "jwk", "x5u", "x5c")
_UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
_SEGMENT = re.compile(r"^[A-Za-z0-9_-]+$")

AVRIK_KEYS: dict[str, Any] = json.loads(files(__package__).joinpath("keys.json").read_text())
"""Avrik's license public keys, the same set as go/licensing/keys.json. Keys are only added."""


@dataclass(frozen=True)
class Limits:
    seats: int | None = None
    apps: int | None = None


@dataclass(frozen=True)
class Check:
    """A license key's result. When ``licensed`` is False, ``reason`` says why and the other fields are empty."""

    licensed: bool
    reason: str = ""
    stage: str = ""
    ends_at: datetime | None = None
    next_stage_at: datetime | None = None
    limits: Limits = Limits()
    edition: str = ""
    license_id: str = ""
    customer: str = ""


def _refused(reason: str) -> Check:
    return Check(licensed=False, reason=reason)


def stage_of(
    ends_at: datetime | None,
    grace_days: int = DEFAULT_GRACE_DAYS,
    read_only_days: int = DEFAULT_READ_ONLY_DAYS,
    now: datetime | None = None,
) -> tuple[str, datetime | None]:
    """The stage at ``now``, and when the next one starts (None when none follows), as in go/licensing/stage.go."""
    if ends_at is None:
        return "active", None
    now = now or datetime.now(UTC)
    read_only_at = ends_at + timedelta(days=grace_days)
    locked_at = read_only_at + timedelta(days=read_only_days)
    expiring_at = ends_at - timedelta(days=WARNING_DAYS)
    if now < expiring_at:
        return "active", expiring_at
    if now < ends_at:
        return "expiring", ends_at
    if now < read_only_at:
        return "grace", read_only_at
    if now < locked_at:
        return "read-only", locked_at
    return "locked", None


def _decode(segment: str) -> bytes | None:
    if "=" in segment:
        return None
    try:
        return base64.b64decode(segment + "=" * (-len(segment) % 4), altchars=b"-_", validate=True)
    except (binascii.Error, ValueError):
        return None


def _js_length(value: str) -> int:
    return len(value.encode("utf-16-le")) // 2


def _string(claims: dict[str, Any], name: str, low: int, high: int = 0) -> str | None:
    value = claims.get(name)
    if not isinstance(value, str):
        return None
    length = _js_length(value)
    if length < low or (high > 0 and length > high):
        return None
    return value


def _number(claims: dict[str, Any], name: str) -> float | None:
    value = claims.get(name)
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value)


def _int_in(value: object, low: int, high: int) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    if isinstance(value, float) and not value.is_integer():
        return None
    if value < low or value > high:
        return None
    return int(value)


@dataclass
class _Claims:
    jti: str
    customer: str
    edition: str
    scope_org: str
    scope_installation: str
    modules: dict[str, Limits]
    nbf: float
    exp: float
    grace_days: int
    read_only_days: int


def _claims(payload: bytes) -> _Claims | None:
    try:
        raw: object = json.loads(payload)
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(raw, dict):
        return None
    m = cast(dict[str, Any], raw)
    if _string(m, "iss", 0) != "avrik":
        return None
    jti = _string(m, "jti", 1, 100)
    if jti is None or _string(m, "sub", 1) is None:
        return None
    customer = _string(m, "customer", 1, 200)
    edition = _string(m, "edition", 0)
    if customer is None or edition not in ("pro", "enterprise"):
        return None
    # scope: exactly one of {"org": uuid} or {"installation": uuid}.
    scope = m.get("scope")
    if not isinstance(scope, dict) or len(cast(dict[str, Any], scope)) != 1:
        return None
    scope_org = scope_installation = ""
    for name, value in cast(dict[str, Any], scope).items():
        if not isinstance(value, str) or not _UUID.match(value):
            return None
        if name == "org":
            scope_org = value
        elif name == "installation":
            scope_installation = value
        else:
            return None
    # modules: at least one, each {"seats"?: int ≥ 1, "apps"?: int ≥ 1}.
    modules_raw = m.get("modules")
    if not isinstance(modules_raw, dict) or not modules_raw:
        return None
    modules: dict[str, Limits] = {}
    for module, fields in cast(dict[str, Any], modules_raw).items():
        if not module or not isinstance(fields, dict):
            return None
        limits: dict[str, int] = {}
        for name in ("seats", "apps"):
            if name in fields:
                count = _int_in(cast(dict[str, Any], fields)[name], 1, _MAX_INT32)
                if count is None:
                    return None
                limits[name] = count
        modules[module] = Limits(**limits)
    nbf, exp = _number(m, "nbf"), _number(m, "exp")
    if _number(m, "iat") is None or nbf is None or exp is None or not exp > nbf:
        return None
    grace_days, read_only_days = DEFAULT_GRACE_DAYS, DEFAULT_READ_ONLY_DAYS
    if "grace_days" in m:
        value = _int_in(m["grace_days"], 0, MAX_STAGE_DAYS)
        if value is None:
            return None
        grace_days = value
    if "read_only_days" in m:
        value = _int_in(m["read_only_days"], 0, MAX_STAGE_DAYS)
        if value is None:
            return None
        read_only_days = value
    return _Claims(jti, customer, edition, scope_org, scope_installation, modules, nbf, exp, grace_days, read_only_days)


def _key(kid: str, sets: list[dict[str, Any] | None]) -> dict[str, Any] | None:
    for key_set in sets:
        if not isinstance(key_set, dict):
            continue
        for key in key_set.get("keys") or []:
            if isinstance(key, dict) and cast(dict[str, Any], key).get("kid") == kid:
                return cast(dict[str, Any], key)
    return None


def _signature_valid(key: dict[str, Any], signing_input: bytes, signature: bytes) -> bool:
    if key.get("kty") != "OKP" or key.get("crv") != "Ed25519" or key.get("alg", "EdDSA") != "EdDSA":
        return False
    x = _decode(str(key.get("x") or ""))
    if x is None or len(x) != 32:
        return False
    try:
        Ed25519PublicKey.from_public_bytes(x).verify(signature, signing_input)
    except (InvalidSignature, ValueError):
        return False
    return True


def _time(seconds: float) -> datetime:
    return datetime.fromtimestamp(0, UTC) + timedelta(milliseconds=round(seconds * 1000))


def verify(
    token: str,
    module: str,
    org_id: str | None = None,
    installation_id: str | None = None,
    now: datetime | None = None,
    test_keys: dict[str, Any] | None = None,
) -> Check:
    """Checks a license key for a paid module, with Avrik's keys plus ``test_keys``."""
    now = now or datetime.now(UTC)
    token = token.strip()
    parts = token.split(".")
    # 1. malformed.
    header_bytes = _decode(parts[0])
    if header_bytes is None:
        return _refused("malformed")
    try:
        header: object = json.loads(header_bytes)
    except (ValueError, UnicodeDecodeError):
        return _refused("malformed")
    if not isinstance(header, dict):
        return _refused("malformed")
    fields = cast(dict[str, Any], header)
    kid = fields.get("kid")
    if fields.get("alg") != "EdDSA" or fields.get("typ") != LICENSE_TYPE or not isinstance(kid, str) or not kid:
        return _refused("malformed")
    if any(name in fields for name in _FORBIDDEN_HEADERS):
        return _refused("malformed")
    if len(parts) != 3 or not all(_SEGMENT.match(part) for part in parts):
        return _refused("malformed")
    payload, signature = _decode(parts[1]), _decode(parts[2])
    if payload is None or signature is None:
        return _refused("malformed")
    c = _claims(payload)
    if c is None:
        return _refused("malformed")
    # 2. unknown-signer.
    key = _key(kid, [AVRIK_KEYS, test_keys])
    if key is None:
        return _refused("unknown-signer")
    # 3. invalid-signature.
    if not _signature_valid(key, f"{parts[0]}.{parts[1]}".encode(), signature):
        return _refused("invalid-signature")
    # 4. wrong-scope.
    if c.scope_org and org_id and c.scope_org != org_id:
        return _refused("wrong-scope")
    if c.scope_installation and installation_id and c.scope_installation != installation_id:
        return _refused("wrong-scope")
    ends_at = _time(c.exp)
    # 5. not-yet-valid, with the clock tolerance.
    if _time(c.nbf) > now + CLOCK_TOLERANCE:
        return _refused("not-yet-valid")
    # 6. ended: at or after the locked date.
    locked_at = ends_at + timedelta(days=c.grace_days + c.read_only_days)
    if now >= locked_at:
        return _refused("ended")
    limits = c.modules.get(module)
    if limits is None:
        return _refused("module-not-covered")
    stage, next_at = stage_of(ends_at, c.grace_days, c.read_only_days, now)
    return Check(
        licensed=True,
        stage=stage,
        ends_at=ends_at,
        next_stage_at=next_at,
        limits=limits,
        edition=c.edition,
        license_id=c.jti,
        customer=c.customer,
    )
