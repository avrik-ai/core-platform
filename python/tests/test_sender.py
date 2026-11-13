"""Delivery: refusals set aside once, retries, the limit, and one flush at a time (FR-017 to FR-019, SC-005, T037)."""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any

from avrik_core_platform.authz import Authorizer, Resource
from avrik_core_platform.authz._records import DecisionRecord
from avrik_core_platform.authz._sender import Refused, Sender
from avrik_core_platform.authz._spool import SpoolFile
from fakes import APP, BASE, CREDENTIAL, FakeConsole, claims

RESOURCE = Resource("compliance::Policy", "p1", APP)


def make(console: FakeConsole, directory: Path, **options: object) -> Authorizer:
    return Authorizer(BASE, CREDENTIAL, spool_dir=str(directory), http=console.http(), **options)  # pyright: ignore[reportArgumentType]


def flush(a: Authorizer) -> None:
    assert a._spool is not None
    assert a._spool.sender is not None
    a._spool.sender.flush(time.monotonic() + 10)


def stop_sender(a: Authorizer) -> None:
    """Stops the background loop, so the test flushes when it chooses."""
    a.check(claims(), "compliance:policy:read", Resource("compliance::Policy", "warm", APP))
    assert a._spool is not None
    assert a._spool.sender is not None
    a._spool.sender.stop.set()
    a._spool.sender.thread.join(5)


def test_one_refused_record_is_set_aside_once_and_the_rest_delivered(tmp_path: Path) -> None:
    console = FakeConsole()
    console.decisions_down = True
    a = make(console, tmp_path)
    stop_sender(a)
    for index in range(10):
        a.check(claims(), "compliance:policy:read", Resource("compliance::Policy", f"p{index}", APP))
    console.decisions_down = False
    console.refuse = lambda record: "the org was removed" if record["resource"].get("id") == "p3" else None
    start = time.monotonic()
    flush(a)
    assert time.monotonic() - start < 10  # SC-005
    delivered = [r["resource"]["id"] for r in console.records]
    assert len(delivered) == 10
    assert "p3" not in delivered
    rejected = Path(a._spool.file.path + ".rejected").read_text().splitlines()  # type: ignore[union-attr]
    assert [json.loads(line)["resource"]["id"] for line in rejected] == ["p3"]
    flush(a)
    assert len(Path(a._spool.file.path + ".rejected").read_text().splitlines()) == 1  # type: ignore[union-attr]
    a._bundles.close()


def test_a_refusal_naming_no_record_is_retried(tmp_path: Path) -> None:
    console = FakeConsole()
    console.refuse_without_index = True
    a = make(console, tmp_path)
    stop_sender(a)
    a.check(claims(), "compliance:policy:read", RESOURCE)
    try:
        flush(a)
        raise AssertionError("the flush should fail")
    except Refused:
        pass
    console.refuse_without_index = False
    flush(a)
    assert len(console.records) == 2
    assert not Path(a._spool.file.path + ".rejected").exists()  # type: ignore[union-attr]
    a._bundles.close()


def test_a_line_that_isnt_json_is_set_aside_alone(tmp_path: Path) -> None:
    sent: list[list[bytes]] = []
    spool = SpoolFile(str(tmp_path), 1 << 20)
    sender = Sender(spool, lambda lines, _timeout: sent.append(lines), every=3600)
    assert spool.fd is not None
    with spool.lock:
        spool.size += __import__("os").write(spool.fd, b'{"id":"a"}\n{"id":\n{"id":"b"}\n')
    sender.flush(time.monotonic() + 5)
    assert sent == [[b'{"id":"a"}', b'{"id":"b"}']]
    assert Path(spool.path + ".rejected").read_text() == '{"id":\n'
    sender.stop.set()
    spool.stop_committer()
    spool.release()


def test_set_aside_records_count_toward_the_limit(tmp_path: Path) -> None:
    console = FakeConsole()
    console.refuse = lambda _record: "refused"
    a = make(console, tmp_path, spool_max=3000)
    stop_sender(a)
    for _ in range(6):
        a.check(claims(), "compliance:policy:read", RESOURCE)
    flush(a)
    denied = None
    for _ in range(20):
        decision = a.check(claims(), "compliance:policy:read", RESOURCE)
        if not decision.allowed:
            denied = decision
            break
        flush(a)
    assert denied is not None
    assert denied.error is not None
    assert ".rejected; review them" in denied.error
    a._bundles.close()


def test_checks_stay_fast_while_a_slow_delivery_runs(tmp_path: Path) -> None:
    console = FakeConsole()
    a = make(console, tmp_path)
    stop_sender(a)
    for _ in range(5):
        a.check(claims(), "compliance:policy:read", RESOURCE)
    console.delay = 1.0
    flushing = threading.Thread(target=lambda: flush(a))
    flushing.start()
    time.sleep(0.1)
    for _ in range(10):
        start = time.perf_counter()
        assert a.check(claims(), "compliance:policy:read", RESOURCE).allowed
        assert time.perf_counter() - start < 0.1
    flushing.join()
    a._bundles.close()


def test_one_flush_at_a_time_and_batches_of_500(tmp_path: Path) -> None:
    calls: list[int] = []
    active = 0
    most = 0
    lock = threading.Lock()

    def send(lines: list[bytes], _timeout: float) -> None:
        nonlocal active, most
        with lock:
            active += 1
            most = max(most, active)
        calls.append(len(lines))
        time.sleep(0.05)
        with lock:
            active -= 1

    spool = SpoolFile(str(tmp_path), 1 << 30)
    from datetime import UTC, datetime

    from avrik_core_platform._uuid7 import uuid7

    records: list[Any] = []
    for index in range(1200):
        record = DecisionRecord(
            id=uuid7(),
            org_id="0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e01",
            at=datetime.now(UTC),
            principal_type="user",
            principal_id="0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e03",
            action="compliance:policy:read",
            resource_type="compliance::Policy",
            resource_id=f"p{index}",
            allowed=True,
        )
        records.append(spool.submit(record))
    for future in records:
        future.result(5)
    sender = Sender(spool, send, every=3600)  # its loop flushes once at start, alongside the threads below
    threads = [threading.Thread(target=lambda: sender.flush(time.monotonic() + 10)) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert most == 1
    assert calls == [500, 500, 200]
    assert spool.size == 0
    sender.stop.set()
    spool.stop_committer()
    spool.release()
