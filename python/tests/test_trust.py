"""The trust module against the console's shared fixtures (go/trust/testdata/published.json): it accepts what the
console published, refuses any change, and signs batches byte for byte as the console expects."""

from __future__ import annotations

import base64
import json
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from avrik_core_platform import trust
from fixtures import TRUST_FIXTURES, load


def _secrets(fixtures: dict[str, Any]) -> trust.Secrets:
    seed = bytes([fixtures["backend"]["seedByte"]]) * 32
    key = "cbs1." + base64.urlsafe_b64encode(seed).rstrip(b"=").decode()
    return trust.parse_secrets(fixtures["backend"]["id"], key, fixtures["bundleKey"], fixtures["rootPublic"])


@pytest.fixture
def published() -> dict[str, Any]:
    return load(TRUST_FIXTURES)


def _manifest(f: dict[str, Any]) -> trust.ManifestRow:
    m = f["manifest"]
    return trust.ManifestRow(m["keyVersion"], m["body"], m["signature"])


def _bundle(f: dict[str, Any], **changes: Any) -> trust.BundleRow:
    b = {**f["bundle"], **changes}
    return trust.BundleRow(b["orgId"], b["version"], b["keyVersion"], b["nonce"], b["payload"], b["signature"])


def _flip(value: str, at: int) -> str:
    return value[:at] + ("B" if value[at] == "A" else "A") + value[at + 1 :]


def test_accepts_what_the_console_published(published: dict[str, Any]) -> None:
    secrets = _secrets(published)
    now = published["now"] / 1000
    manifest = trust.verify_manifest(secrets.root_keys, _manifest(published), now)
    version, locked, digest = manifest.orgs[published["bundle"]["orgId"]]
    assert version == published["bundle"]["version"]
    assert not locked
    assert trust.open_bundle(secrets, _bundle(published), version, digest).decode() == published["bundlePlaintext"]
    k = published["keys"]
    trust.verify_keys(
        secrets.root_keys, trust.KeysRow(k["version"], k["keyVersion"], k["jwks"], k["signature"]), manifest.keys
    )


def test_refuses_a_changed_byte(published: dict[str, Any]) -> None:
    secrets = _secrets(published)
    now = published["now"] / 1000
    m = published["manifest"]
    with pytest.raises(trust.Tampered):
        trust.verify_manifest(
            secrets.root_keys,
            trust.ManifestRow(1, m["body"].replace('"locked":true', '"locked":false'), m["signature"]),
            now,
        )
    with pytest.raises(trust.Tampered):
        trust.verify_manifest(secrets.root_keys, trust.ManifestRow(1, m["body"], _flip(m["signature"], 10)), now)
    b = published["bundle"]
    for change in (
        {"payload": _flip(b["payload"], 20)},
        {"nonce": _flip(b["nonce"], 2)},
        {"signature": _flip(b["signature"], 5)},
        {"orgId": "01950000-0000-7000-8000-00000000dead"},
        {"version": b["version"] + 1},
    ):
        row = _bundle(published, **change)
        with pytest.raises(trust.Tampered):
            trust.open_bundle(secrets, row, row.version, trust.link(b["signature"]))
    with pytest.raises(trust.Tampered):
        trust.open_bundle(secrets, _bundle(published), b["version"] + 1, trust.link(b["signature"]))
    with pytest.raises(trust.Tampered):
        trust.open_bundle(secrets, _bundle(published), b["version"], "0" * 64)
    k = published["keys"]
    keys = json.loads(k["jwks"])
    keys["keys"].append({"kty": "OKP", "crv": "Ed25519", "x": "AAAA", "kid": "added"})
    with pytest.raises(trust.Tampered):
        trust.verify_keys(
            secrets.root_keys,
            trust.KeysRow(k["version"], k["keyVersion"], json.dumps(keys, separators=(",", ":")), k["signature"]),
            k["version"],
        )


def test_refuses_another_keys_signature(published: dict[str, Any]) -> None:
    other = Ed25519PrivateKey.from_private_bytes(bytes([9]) * 32).public_key()
    with pytest.raises(trust.Tampered):
        trust.verify_manifest({1: other}, _manifest(published), published["now"] / 1000)


def test_freshness(published: dict[str, Any]) -> None:
    secrets = _secrets(published)
    issued = published["now"] / 1000
    expires = issued + 300
    for now in (issued - 59, expires + 59):
        trust.verify_manifest(secrets.root_keys, _manifest(published), now)
    with pytest.raises(trust.Tampered):
        trust.verify_manifest(secrets.root_keys, _manifest(published), issued - 61)
    with pytest.raises(trust.Stale):
        trust.verify_manifest(secrets.root_keys, _manifest(published), expires + 61)
    newer = trust.Manifest(published["now"] + 1, 0, {}, 0, [])
    with pytest.raises(trust.Stale):
        trust.verify_manifest(secrets.root_keys, _manifest(published), issued, newer)


def test_signs_batches_as_the_console_expects(published: dict[str, Any]) -> None:
    secrets = _secrets(published)
    previous = trust.FIRST_PREVIOUS
    for want in published["batches"]:
        assert want["previous"] == previous
        got = trust.sign_batch(secrets, want["stream"], want["batch"], want["kind"], previous, want["payload"])
        assert got.signature == want["signature"]
        previous = trust.link(got.signature)


def test_parses_settings(published: dict[str, Any]) -> None:
    good = "cbs1." + "A" * 43
    for bad in (
        ("not-an-id", good, published["bundleKey"], published["rootPublic"]),
        (published["backend"]["id"], "cbs1.short", published["bundleKey"], published["rootPublic"]),
        (published["backend"]["id"], good, "", published["rootPublic"]),
        (published["backend"]["id"], good, published["bundleKey"], "cpp1.x.y"),
    ):
        with pytest.raises(ValueError):
            trust.parse_secrets(*bad)
    assert "Ed25519" not in repr(_secrets(published))
