"""Reading what the console publishes for backends, and signing what they report (docs/python.md, "Backends and the
database").

Every signed message is a list of fields, each its length (4 bytes, big-endian) and its UTF-8 bytes; the first field
names the format. Bundles are AES-256-GCM, bound to their org and version. The shared fixtures in
``go/trust/testdata/published.json`` prove this module, the console and the Go SDK agree byte for byte.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import struct
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from cryptography.exceptions import InvalidSignature, InvalidTag
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from avrik_core_platform.keyservice import KeyService
from avrik_core_platform.trust._wrapped import KeyUnavailableError, Unwrapper, is_wrapped, parse_wrapped

__all__ = [
    "CLOCK_SKEW",
    "FIRST_PREVIOUS",
    "Batch",
    "BundleRow",
    "KeyUnavailableError",
    "KeysRow",
    "Manifest",
    "ManifestRow",
    "Secrets",
    "Stale",
    "Tampered",
    "env_secrets",
    "link",
    "message",
    "open_bundle",
    "parse_secrets",
    "sign_batch",
    "verify_keys",
    "verify_manifest",
]

PUBLISHED = "core-platform/published/v1"
INBOX = "core-platform/inbox/v1"
BUNDLE_AAD = "core-platform/bundle/v1"

FIRST_PREVIOUS = "0" * 64
"""The previous link of a stream's first batch."""

CLOCK_SKEW = 60.0
"""How far, in seconds, a backend's clock may differ from the console's."""


class Tampered(ValueError):
    """Something published doesn't verify: a changed byte, another key's signature, or the wrong version."""


class Stale(ValueError):
    """The manifest expired, or is older than one already accepted."""


def _b64decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _b64encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode()


def message(*fields: str | int) -> bytes:
    """A signed message from its fields."""
    out = bytearray()
    for value in fields:
        data = str(value).encode()
        out += struct.pack(">I", len(data)) + data
    return bytes(out)


@dataclass(frozen=True)
class Secrets:
    """What ``core-platform trust backend add`` gives a backend. Keys are by installation key version."""

    backend_id: str
    signing_key: Ed25519PrivateKey = field(repr=False)
    bundle_keys: dict[int, bytes] = field(repr=False)
    root_keys: dict[int, Ed25519PublicKey] = field(repr=False)


_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def env_secrets(services: list[KeyService] | None = None) -> Secrets:
    """Reads CORE_PLATFORM_BACKEND_ID, CORE_PLATFORM_BACKEND_KEY, CORE_PLATFORM_BUNDLE_KEY and
    CORE_PLATFORM_ROOT_PUBLIC_KEY. The last two may list several versions, separated by commas. Values wrapped by a
    key service are unwrapped once, with the key service each one names (``services``, or loaded from the
    environment); a failure is a KeyUnavailableError."""
    return parse_secrets(
        os.environ.get("CORE_PLATFORM_BACKEND_ID", ""),
        os.environ.get("CORE_PLATFORM_BACKEND_KEY", ""),
        os.environ.get("CORE_PLATFORM_BUNDLE_KEY", ""),
        os.environ.get("CORE_PLATFORM_ROOT_PUBLIC_KEY", ""),
        services=services,
    )


def _versioned(text: str, prefix: str, name: str, size: int) -> dict[int, bytes]:
    out: dict[int, bytes] = {}
    for item in (part.strip() for part in text.split(",")):
        if not item:
            continue
        parts = item.split(".")
        try:
            if len(parts) != 3 or parts[0] != prefix:
                raise ValueError
            version = int(parts[1])
            raw = _b64decode(parts[2])
            if version < 1 or len(raw) != size:
                raise ValueError
        except ValueError:
            raise ValueError(f"{name} must be {prefix}.<version>.<key> values, separated by commas") from None
        out[version] = raw
    if not out:
        raise ValueError(f"{name} is required")
    return out


def _wrapped_bundle_keys(text: str, backend_id: str, unwrapper: Unwrapper) -> dict[int, bytes]:
    items = [part.strip() for part in text.split(",") if part.strip()]
    if not all(is_wrapped(item) for item in items):
        raise KeyUnavailableError("CORE_PLATFORM_BUNDLE_KEY mixes wrapped and plain keys")
    out: dict[int, bytes] = {}
    for index, item in enumerate(items, start=1):
        label = f"Bundle key {index} in CORE_PLATFORM_BUNDLE_KEY"
        value = parse_wrapped(item, label)
        if value.version < 1:
            raise KeyUnavailableError(f"{label} has version 0")
        if value.version in out:
            raise KeyUnavailableError(f"CORE_PLATFORM_BUNDLE_KEY has two keys with version {value.version}")
        out[value.version] = unwrapper.unwrap(value, f"backend:{backend_id}:bundle:{value.version}", label)
    return out


def parse_secrets(
    backend_id: str,
    backend_key: str,
    bundle_keys: str,
    root_keys: str,
    *,
    services: list[KeyService] | None = None,
    env: Mapping[str, str] | None = None,
    unwrapper: Unwrapper | None = None,
) -> Secrets:
    """Checks and decodes a backend's settings, unwrapping wrapped values once."""
    if not _UUID.match(backend_id):
        raise ValueError("CORE_PLATFORM_BACKEND_ID must be the id `core-platform trust backend add` printed")
    key = backend_key.strip()
    wrapped_bundles = "cpw1." in bundle_keys
    if unwrapper is None and (is_wrapped(key) or wrapped_bundles):
        unwrapper = Unwrapper(services, os.environ if env is None else env)
    if is_wrapped(key):
        value = parse_wrapped(key, "CORE_PLATFORM_BACKEND_KEY")
        if value.version != 0:
            raise KeyUnavailableError("CORE_PLATFORM_BACKEND_KEY must be a signing key's wrapped value, version 0")
        assert unwrapper is not None
        seed = unwrapper.unwrap(value, f"backend:{backend_id}:signing", "CORE_PLATFORM_BACKEND_KEY")
    else:
        try:
            if not key.startswith("cbs1."):
                raise ValueError
            seed = _b64decode(key[5:])
            if len(seed) != 32:
                raise ValueError
        except ValueError:
            raise ValueError(
                "CORE_PLATFORM_BACKEND_KEY must be the cbs1.… key `core-platform trust backend add` printed"
            ) from None
    roots = {
        version: Ed25519PublicKey.from_public_bytes(raw)
        for version, raw in _versioned(root_keys, "cpp1", "CORE_PLATFORM_ROOT_PUBLIC_KEY", 32).items()
    }
    return Secrets(
        backend_id=backend_id,
        signing_key=Ed25519PrivateKey.from_private_bytes(seed),
        bundle_keys=(
            _wrapped_bundle_keys(bundle_keys, backend_id, unwrapper)
            if wrapped_bundles and unwrapper is not None
            else _versioned(bundle_keys, "cbk1", "CORE_PLATFORM_BUNDLE_KEY", 32)
        ),
        root_keys=roots,
    )


def _verify(roots: dict[int, Ed25519PublicKey], version: int, data: bytes, signature: str) -> bool:
    key = roots.get(version)
    if key is None:
        return False
    try:
        raw = _b64decode(signature)
        if len(raw) != 64:
            return False
        key.verify(raw, data)
        return True
    except (InvalidSignature, ValueError):
        return False


@dataclass(frozen=True)
class ManifestRow:
    key_version: int
    body: str
    signature: str


@dataclass(frozen=True)
class Manifest:
    """The console's signed list of every org's bundle version. Times are milliseconds since the epoch."""

    issued: int
    expires: int
    orgs: dict[str, tuple[int, bool, str]]  # org id → (bundle version, locked, SHA-256 hex of its bundle's signature)
    keys: int
    backends: list[str]


def verify_manifest(
    roots: dict[int, Ed25519PublicKey], row: ManifestRow, now: float, last: Manifest | None = None
) -> Manifest:
    """Checks the manifest's signature and freshness at ``now`` (seconds since the epoch): issued no later than now
    plus CLOCK_SKEW, not expired more than CLOCK_SKEW ago, and not older than ``last``."""
    if not _verify(roots, row.key_version, message(PUBLISHED, "manifest", row.key_version, row.body), row.signature):
        raise Tampered("the manifest's signature doesn't verify")
    try:
        body: dict[str, Any] = json.loads(row.body)
        manifest = Manifest(
            issued=int(body["issued"]),
            expires=int(body["expires"]),
            orgs={
                str(org): (int(entry["v"]), bool(entry["locked"]), str(entry["s"]))
                for org, entry in body["orgs"].items()
            },
            keys=int(body["keys"]),
            backends=[str(item) for item in body.get("backends", [])],
        )
    except (ValueError, KeyError, TypeError, AttributeError):
        raise Tampered("the manifest's body can't be read") from None
    at = int(now * 1000)
    skew = int(CLOCK_SKEW * 1000)
    if manifest.issued > at + skew:
        raise Tampered("the manifest is issued in the future")
    if at > manifest.expires + skew:
        raise Stale("the manifest expired")
    if last is not None and manifest.issued < last.issued:
        raise Stale("the manifest is older than one already read")
    return manifest


@dataclass(frozen=True)
class BundleRow:
    org_id: str
    version: int
    key_version: int
    nonce: str
    payload: str
    signature: str


def open_bundle(secrets: Secrets, row: BundleRow, want: int, digest: str) -> bytes:
    """Checks the bundle's signature and that it's the one the manifest names, by version and ``digest`` (the SHA-256
    of its signature), then decrypts it."""
    signed = message(PUBLISHED, "bundle", row.org_id, row.version, row.key_version, row.nonce, row.payload)
    if not _verify(secrets.root_keys, row.key_version, signed, row.signature):
        raise Tampered(f"org {row.org_id}'s bundle signature doesn't verify")
    if row.version != want:
        raise Tampered(f"org {row.org_id}'s bundle is version {row.version}, the manifest names {want}")
    if link(row.signature) != digest:
        raise Tampered(f"org {row.org_id}'s bundle isn't the one the manifest names")
    key = secrets.bundle_keys.get(row.key_version)
    if key is None:
        raise ValueError(f"no bundle key for version {row.key_version}; add it to CORE_PLATFORM_BUNDLE_KEY")
    try:
        return AESGCM(key).decrypt(
            _b64decode(row.nonce), _b64decode(row.payload), message(BUNDLE_AAD, row.org_id, row.version)
        )
    except (InvalidTag, ValueError):
        raise Tampered(f"org {row.org_id}'s bundle doesn't decrypt") from None


@dataclass(frozen=True)
class KeysRow:
    version: int
    key_version: int
    jwks: str
    signature: str


def verify_keys(roots: dict[int, Ed25519PublicKey], row: KeysRow, want: int) -> None:
    """Checks the token key set's signature and that its version is the one the manifest names."""
    if not _verify(
        roots, row.key_version, message(PUBLISHED, "keys", row.version, row.key_version, row.jwks), row.signature
    ):
        raise Tampered("the token key set's signature doesn't verify")
    if row.version != want:
        raise Tampered(f"the token key set is version {row.version}, the manifest names {want}")


@dataclass(frozen=True)
class Batch:
    """One audit_inbox row."""

    backend_id: str
    stream: str
    batch: int
    kind: str
    previous: str
    payload: str
    signature: str


def sign_batch(secrets: Secrets, stream: str, batch: int, kind: str, previous: str, payload: str) -> Batch:
    signed = message(INBOX, secrets.backend_id, stream, batch, kind, previous, payload)
    return Batch(
        secrets.backend_id, stream, batch, kind, previous, payload, _b64encode(secrets.signing_key.sign(signed))
    )


def link(signature: str) -> str:
    """What the next batch's ``previous`` holds: the SHA-256 of this batch's signature, in hex."""
    return hashlib.sha256(signature.encode()).hexdigest()
