"""The database source against the console's shared fixtures: it reads bundles and token keys checked against the
root public key, denies locked and unknown orgs, keeps the last manifest only while it lasts, and sends signed,
linked batches, resending a failed one byte for byte."""

from __future__ import annotations

import base64
import dataclasses
import tempfile
from typing import Any

import pytest

from avrik_core_platform import trust
from avrik_core_platform.authz import Authorizer, DatabaseSource
from avrik_core_platform.authz._source import Duplicate
from fixtures import TRUST_FIXTURES, load


class MemoryStore:
    def __init__(self, f: dict[str, Any]) -> None:
        m, b, k = f["manifest"], f["bundle"], f["keys"]
        self.manifest_row: trust.ManifestRow | None = trust.ManifestRow(m["keyVersion"], m["body"], m["signature"])
        self.bundles = {
            b["orgId"]: trust.BundleRow(
                b["orgId"], b["version"], b["keyVersion"], b["nonce"], b["payload"], b["signature"]
            )
        }
        self.keys_row = trust.KeysRow(k["version"], k["keyVersion"], k["jwks"], k["signature"])
        self.batches: list[trust.Batch] = []
        self.fail_next: Exception | None = None

    def manifest(self) -> trust.ManifestRow | None:
        return self.manifest_row

    def bundle(self, org: str) -> trust.BundleRow | None:
        return self.bundles.get(org)

    def keys(self) -> trust.KeysRow | None:
        return self.keys_row

    def insert(self, batch: trust.Batch) -> None:
        if self.fail_next is not None:
            error, self.fail_next = self.fail_next, None
            if isinstance(error, Duplicate):
                self.batches.append(batch)
            raise error
        if any(have.stream == batch.stream and have.batch == batch.batch for have in self.batches):
            raise Duplicate()
        self.batches.append(batch)


@pytest.fixture
def published() -> dict[str, Any]:
    return load(TRUST_FIXTURES)


def _source(f: dict[str, Any], at: float | None = None) -> tuple[MemoryStore, DatabaseSource]:
    seed = bytes([f["backend"]["seedByte"]]) * 32
    key = "cbs1." + base64.urlsafe_b64encode(seed).rstrip(b"=").decode()
    secrets = trust.parse_secrets(f["backend"]["id"], key, f["bundleKey"], f["rootPublic"])
    store = MemoryStore(f)
    now = at if at is not None else f["now"] / 1000
    clock = {"now": now}
    source = DatabaseSource(lambda: None, secrets, poll=1.0, _store=store, _now=lambda: clock["now"])  # pyright: ignore[reportArgumentType]
    source.clock = clock  # pyright: ignore[reportAttributeAccessIssue]
    return store, source


def test_reads_what_the_console_published(published: dict[str, Any]) -> None:
    _, source = _source(published)
    org = published["bundle"]["orgId"]
    status, snapshot, version = source.fetch(org, "")
    assert (status, version) == (200, "7")
    assert snapshot is not None
    assert source.fetch(org, version)[0] == 304
    for other in ("01950000-0000-7000-8000-00000000dead", "01950000-0000-7000-8000-00000000beef"):
        assert source.fetch(other, "")[0] == 404
    assert b"Ed25519" in source.token_keys()


def test_refuses_what_doesnt_verify(published: dict[str, Any]) -> None:
    store, source = _source(published)
    org = published["bundle"]["orgId"]
    row = store.bundles[org]
    store.bundles[org] = dataclasses.replace(row, payload="A" + row.payload[1:])
    with pytest.raises(trust.Tampered):
        source.fetch(org, "")
    store.keys_row = dataclasses.replace(store.keys_row, jwks=store.keys_row.jwks.replace("Ed25519", "X25519"))
    with pytest.raises(trust.Tampered):
        source.token_keys()


def test_keeps_the_last_manifest_until_it_expires(published: dict[str, Any]) -> None:
    store, source = _source(published)
    source.manifest()
    assert store.manifest_row is not None
    store.manifest_row = trust.ManifestRow(
        1, '{"issued":1,"expires":2,"orgs":{},"keys":0}', store.manifest_row.signature
    )
    clock = source.clock  # pyright: ignore[reportAttributeAccessIssue]
    clock["now"] += 120
    source.manifest()
    clock["now"] += 300
    with pytest.raises(ConnectionError):
        source.manifest()
    with pytest.raises(ConnectionError):
        source.fetch(published["bundle"]["orgId"], "")


def test_sends_signed_linked_batches(published: dict[str, Any]) -> None:
    store, source = _source(published)
    source.send_decisions([b'{"id":"a"}', b'{"id":"b"}'], 1.0)
    store.fail_next = OSError("connection reset")
    with pytest.raises(ConnectionError):
        source.send_events([b'{"id":"c"}'], 1.0)
    source.send_decisions([b'{"id":"d"}'], 1.0)
    assert [batch.batch for batch in store.batches] == [1, 2, 3]
    previous = trust.FIRST_PREVIOUS
    for batch in store.batches:
        assert batch.previous == previous
        assert batch.stream == source.stream
        previous = trust.link(batch.signature)
    assert store.batches[0].payload == '[{"id":"a"},{"id":"b"}]'
    assert [batch.kind for batch in store.batches] == ["decisions", "events", "decisions"]
    store.fail_next = Duplicate()
    source.send_decisions([b'{"id":"e"}'], 1.0)
    assert source.batch == 4


def test_an_authorizer_with_a_database_source(published: dict[str, Any]) -> None:
    _, source = _source(published)
    with Authorizer(source=source, spool_dir=tempfile.mkdtemp()) as authorizer:
        assert "source=" in repr(authorizer)
        snapshot = authorizer._bundles.snapshot(published["bundle"]["orgId"], 1.0)  # pyright: ignore[reportPrivateUsage]
        assert snapshot is not None
    with pytest.raises(ValueError):
        Authorizer()
