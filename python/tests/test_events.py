"""Module events (feature 011): recording, refusals, the spool line, delivery and the FastAPI helper."""

from __future__ import annotations

import asyncio
import json
import os
import threading
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest

from avrik_core_platform.auth import Claims
from avrik_core_platform.authz import (
    Authorizer,
    EventRefused,
    EventResource,
    EventSink,
    Resource,
)
from avrik_core_platform.authz._events import (
    CheckedEvent,
    canonical_json,
    details_problem,
    event_line,
    looks_like_credential,
    sensitive_name,
)
from avrik_core_platform.authz._records import DecisionRecord
from avrik_core_platform.authz._spool import PREFIX, SpoolFile
from avrik_core_platform.errors import CorePlatformError
from avrik_core_platform.errors import EventRefused as ErrorsEventRefused
from fakes import APP, BASE, CREDENTIAL, ORG, USER, FakeConsole, MemorySink, bundle, claims

POLICY = EventResource("compliance::Policy", "p1", APP)
OTHER_ORG = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5eff"
AT = datetime(2026, 11, 14, 10, 0, 0, 123456, tzinfo=UTC)


def make(console: FakeConsole, directory: Path, **options: object) -> Authorizer:
    return Authorizer(BASE, CREDENTIAL, spool_dir=str(directory), http=console.http(), **options)  # pyright: ignore[reportArgumentType]


def spool_lines(directory: Path) -> list[dict[str, Any]]:
    [path] = sorted(directory.glob(f"{PREFIX}*.spool"))
    return [json.loads(line) for line in path.read_text().splitlines()]


def stop_sender(a: Authorizer) -> None:
    """Starts the spool, then stops its background loop, so the test flushes when it chooses."""
    a.check(claims(), "compliance:policy:read", Resource("compliance::Policy", "warm", APP))
    assert a._spool is not None
    assert a._spool.sender is not None
    a._spool.sender.stop.set()
    a._spool.sender.thread.join(5)


def flush(a: Authorizer) -> None:
    assert a._spool is not None
    assert a._spool.sender is not None
    a._spool.sender.flush(time.monotonic() + 10)


def rejected(a: Authorizer) -> list[dict[str, Any]]:
    assert a._spool is not None
    assert a._spool.file is not None
    path = Path(a._spool.file.path + ".rejected")
    return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


def test_the_error_is_exported_from_both_modules() -> None:
    assert EventRefused is ErrorsEventRefused
    assert issubclass(EventRefused, CorePlatformError)
    error = EventRefused("the module is off in the App")
    assert error.reason == "the module is off in the App"
    assert "the module is off in the App" in str(error)


# Recording.


def test_an_event_is_on_disk_when_record_event_returns(tmp_path: Path) -> None:
    console = FakeConsole()
    console.events_down = True
    a = make(console, tmp_path)
    a._wall = lambda: AT
    event_id = a.record_event(claims(), "compliance:policy:publish", resource=POLICY, details={"rows": 120, "b": [1.5]})
    [line] = spool_lines(tmp_path)
    assert line == {
        "kind": "module_event",
        "id": event_id,
        "org": ORG,
        "app": APP,
        "at": "2026-11-14T10:00:00.123456Z",
        "principal": {"type": "user", "id": USER},
        "action": "compliance:policy:publish",
        "resource": {"type": "compliance::Policy", "id": "p1"},
        "details": {"b": [1.5], "rows": 120},
    }
    [path] = sorted(tmp_path.glob(f"{PREFIX}*.spool"))
    assert (
        path.read_bytes()
        == (
            f'{{"kind":"module_event","id":"{event_id}","org":"{ORG}","app":"{APP}","at":"2026-11-14T10:00:00.123456Z",'
            f'"principal":{{"type":"user","id":"{USER}"}},"action":"compliance:policy:publish",'
            '"resource":{"type":"compliance::Policy","id":"p1"},"details":{"b":[1.5],"rows":120}}\n'
        ).encode()
    )
    a._bundles.close()


def test_a_backend_event_has_no_principal_and_an_org_level_one_no_app(tmp_path: Path) -> None:
    console = FakeConsole()
    console.events_down = True
    a = make(console, tmp_path)
    a.record_event(None, "compliance:rule:sync", resource=EventResource("compliance::Rule", "r1"), org=ORG)
    a.record_event(None, "compliance:sync:run", org=ORG)
    first, second = spool_lines(tmp_path)
    assert "principal" not in first
    assert "app" not in first
    assert first["resource"] == {"type": "compliance::Rule", "id": "r1"}
    assert first["details"] == {}
    assert "resource" not in second
    assert list(second) == ["kind", "id", "org", "at", "action", "details"]
    a._bundles.close()


def test_events_and_decisions_share_the_spool_and_decision_lines_dont_change(tmp_path: Path) -> None:
    console = FakeConsole()
    console.decisions_down = console.events_down = True
    a = make(console, tmp_path)
    a.check(claims(), "compliance:policy:read", Resource("compliance::Policy", "p1", APP))
    a.record_event(claims(), "compliance:sync:run", app=APP)
    decision, event = spool_lines(tmp_path)
    assert "kind" not in decision
    assert list(decision)[:2] == ["id", "org"]
    assert event["kind"] == "module_event"
    a._bundles.close()


def test_the_line_escapes_html_as_go_does() -> None:
    event = CheckedEvent("compliance", ORG, None, canonical_json({"q": "<a&b> \n", "é": 1})[0])  # type: ignore[index]
    line = event_line(
        event_id="019a7b5e-1c00-7000-8000-000000000001",
        event=event,
        at=AT.replace(microsecond=0),
        principal=None,
        action="compliance:sync:run",
        resource=EventResource("compliance::Rule", ""),
    )
    assert line == (
        b'{"kind":"module_event","id":"019a7b5e-1c00-7000-8000-000000000001","org":"' + ORG.encode() + b'",'
        b'"at":"2026-11-14T10:00:00Z","action":"compliance:sync:run","resource":{"type":"compliance::Rule"},'
        b'"details":{"q":"\\u003ca\\u0026b\\u003e\\u2028\\n","\xc3\xa9":1}}\n'
    )


@pytest.mark.parametrize(
    ("caller", "action", "options", "reason"),
    [
        (None, "compliance:sync:run", {}, "an org is required without a caller"),
        (claims(), "compliance:sync:run", {"org": OTHER_ORG}, "the caller is in another org"),
        (claims(), "compliance:policy:read", {"resource": POLICY}, "compliance:policy:read isn't a declared event"),
        (claims(), "compliance:policy:publish", {}, "compliance:policy:publish needs a resource"),
        (
            claims(),
            "compliance:policy:publish",
            {"resource": EventResource("compliance::Policy", "p1")},
            "compliance::Policy needs an App",
        ),
        (
            claims(),
            "compliance:policy:publish",
            {"resource": EventResource("compliance::Rule", "r1")},
            "compliance::Rule isn't a resource type of compliance:policy:publish",
        ),
        (
            claims(),
            "compliance:policy:publish",
            {"resource": POLICY, "app": OTHER_ORG},
            "the resource is in another App",
        ),
        (
            claims(app=OTHER_ORG),
            "compliance:policy:publish",
            {"resource": POLICY},
            "the credential is limited to another App",
        ),
        (claims(), "compliance:sync:run", {"app": OTHER_ORG}, "the App isn't in the org"),
        (
            claims(),
            "compliance:sync:run",
            {"details": {"query": {"apiKey": "x"}}},
            "details.query.apiKey: the name looks like a secret",
        ),
        (claims(), "compliance:sync:run", {"details": {"s": {1, 2}}}, "details must hold only JSON values"),
        (claims(), "compliance:sync:run", {"details": ["x"]}, "details must be an object"),
        (claims(org=OTHER_ORG), "compliance:sync:run", {}, "the org isn't available"),
        (None, "compliance:sync:run", {"org": "../bundles"}, "the org isn't available"),
    ],
)
async def test_refusals(
    tmp_path: Path, caller: Claims | None, action: str, options: dict[str, Any], reason: str
) -> None:
    console = FakeConsole()
    a = make(console, tmp_path)
    with pytest.raises(EventRefused) as refused:
        a.record_event(caller, action, **options)
    assert refused.value.reason == reason
    with pytest.raises(EventRefused) as refused:
        await a.record_event_async(caller, action, **options)
    assert refused.value.reason == reason
    assert a._spool is not None
    assert a._spool.sizes() == (0, 0)  # nothing was spooled
    await a.aclose()


def test_the_module_off_in_the_app_refuses(tmp_path: Path) -> None:
    console = FakeConsole()
    console.set_bundle(bundle(appModules={APP: []}))
    a = make(console, tmp_path)
    with pytest.raises(EventRefused, match="the module is off in the App"):
        a.record_event(claims(), "compliance:policy:publish", resource=POLICY)
    a.close()


def test_an_older_consoles_bundle_declares_no_events(tmp_path: Path) -> None:
    console = FakeConsole()
    old = bundle()
    del old["events"]
    console.set_bundle(old)
    a = make(console, tmp_path)
    with pytest.raises(EventRefused, match="compliance:sync:run isn't a declared event"):
        a.record_event(claims(), "compliance:sync:run")
    a.close()


def test_no_fresh_bundle_refuses(tmp_path: Path) -> None:
    console = FakeConsole()
    console.down = True
    a = make(console, tmp_path, wait=0.2)
    with pytest.raises(EventRefused) as refused:
        a.record_event(claims(), "compliance:sync:run")
    assert refused.value.reason == "the org isn't available"
    a.close()


async def test_no_fresh_bundle_refuses_async(tmp_path: Path) -> None:
    console = FakeConsole()
    console.down = True
    a = make(console, tmp_path, wait=0.2)
    with pytest.raises(EventRefused, match="the org isn't available"):
        await a.record_event_async(claims(), "compliance:sync:run")
    await a.aclose()


def test_a_sink_with_events(tmp_path: Path) -> None:
    console = FakeConsole()
    sink = MemorySink()
    assert isinstance(sink, EventSink)
    a = Authorizer(BASE, CREDENTIAL, audit=sink, http=console.http())
    event_id = a.record_event(claims(), "compliance:sync:run", details={"n": 1})
    [line] = sink.events
    assert line.endswith(b"\n")
    assert json.loads(line)["id"] == event_id
    sink.fail = OSError("disk")
    with pytest.raises(OSError, match="disk"):
        a.record_event(claims(), "compliance:sync:run")
    a.close()


class DecisionsOnly:
    """A sink written before module events: it still type-checks as an AuditSink and still records decisions."""

    def __init__(self) -> None:
        self.records: list[DecisionRecord] = []

    def record(self, record: DecisionRecord) -> None:
        self.records.append(record)

    def close(self, timeout: float) -> None:
        pass


async def test_a_sink_without_events_refuses(tmp_path: Path) -> None:
    console = FakeConsole()
    sink = DecisionsOnly()
    a = Authorizer(BASE, CREDENTIAL, audit=sink, http=console.http())
    assert a.check(claims(), "compliance:policy:read", Resource("compliance::Policy", "p1", APP)).allowed
    assert len(sink.records) == 1
    with pytest.raises(EventRefused) as refused:
        a.record_event(claims(), "compliance:sync:run")
    assert refused.value.reason == "the audit sink doesn't accept events"
    with pytest.raises(EventRefused, match="the audit sink doesn't accept events"):
        await a.record_event_async(claims(), "compliance:sync:run")
    await a.aclose()


def test_a_full_spool_refuses_with_its_message(tmp_path: Path) -> None:
    console = FakeConsole()
    console.events_down = True
    a = make(console, tmp_path, spool_max=1500)
    reasons: list[str] = []
    for _ in range(10):
        try:
            a.record_event(claims(), "compliance:sync:run", app=APP)
        except EventRefused as refused:
            reasons.append(refused.reason)
    assert reasons
    assert reasons[0] == "the decision spool is full because the console can't be reached"
    a._bundles.close()


async def test_async_events_never_wait_on_the_disk_on_the_loop(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    console = FakeConsole()
    a = make(console, tmp_path)
    loop_thread = threading.current_thread()
    syncing: set[threading.Thread] = set()
    real_fsync = os.fsync

    def fsync(fd: int) -> None:
        syncing.add(threading.current_thread())
        real_fsync(fd)

    monkeypatch.setattr(os, "fsync", fsync)
    ids = await asyncio.gather(
        *(
            a.record_event_async(claims(), "compliance:policy:publish", resource=POLICY, details={"i": i})
            for i in range(200)
        )
    )
    assert len(set(ids)) == 200
    assert syncing
    assert loop_thread not in syncing
    spool = a._spool
    assert spool is not None
    assert spool.file is not None
    assert spool.file.syncs < 200  # grouped, as decisions are
    await a.aclose()
    assert sorted(console.event_ids()) == sorted(ids)


# Delivery.


def test_mixed_delivery_sets_refused_lines_aside_by_kind(tmp_path: Path) -> None:
    console = FakeConsole()
    a = make(console, tmp_path)
    stop_sender(a)
    flush(a)
    events: list[str] = []
    for index in range(6):
        a.check(claims(), "compliance:policy:read", Resource("compliance::Policy", f"p{index}", APP))
        events.append(a.record_event(claims(), "compliance:sync:run", app=APP, details={"i": index}))
    console.refuse = lambda record: "refused decision" if record["resource"].get("id") == "p2" else None
    console.refuse_event = lambda event: "refused event" if event["details"].get("i") in (1, 4) else None
    flush(a)
    assert [r["resource"]["id"] for r in console.records] == ["warm", "p0", "p1", "p3", "p4", "p5"]
    assert all("kind" not in r for r in console.records)
    assert console.event_ids() == [events[0], events[2], events[3], events[5]]
    aside = rejected(a)
    assert [line.get("kind", "decision") for line in aside] == ["decision", "module_event", "module_event"]
    assert [line["id"] for line in aside[1:]] == [events[1], events[4]]
    flush(a)  # nothing is set aside twice
    assert len(rejected(a)) == 3
    a._bundles.close()


def test_a_console_without_events_sets_them_aside_and_takes_decisions(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    console = FakeConsole()
    console.events_missing = True
    a = make(console, tmp_path)
    stop_sender(a)
    a.record_event(claims(), "compliance:sync:run", app=APP)
    a.check(claims(), "compliance:policy:read", RESOURCE_P1)
    a.record_event(claims(), "compliance:sync:run")
    flush(a)
    assert [r["resource"]["id"] for r in console.records] == ["warm", "p1"]
    assert [line["kind"] for line in rejected(a)] == ["module_event", "module_event"]
    assert "the console doesn't accept module events" in caplog.text
    assert a._spool is not None
    assert a._spool.file is not None
    assert a._spool.file.size == 0  # emptied: everything was delivered or set aside
    a._bundles.close()


RESOURCE_P1 = Resource("compliance::Policy", "p1", APP)


def test_an_event_outage_is_retried_with_the_chunk(tmp_path: Path) -> None:
    console = FakeConsole()
    console.events_down = True
    a = make(console, tmp_path)
    stop_sender(a)
    flush(a)
    event_id = a.record_event(claims(), "compliance:sync:run")
    a.check(claims(), "compliance:policy:read", RESOURCE_P1)
    with pytest.raises(ConnectionError, match="module events"):
        flush(a)
    console.events_down = False
    flush(a)
    assert console.event_ids() == [event_id]
    assert rejected(a) == []
    a._bundles.close()


def test_a_leftover_file_others_can_write_is_left_alone(tmp_path: Path) -> None:
    # Another local user may have put it in a shared folder, to be delivered as this backend's records.
    planted = tmp_path / f"{PREFIX}other-host-4242-0123456789ab.spool"
    planted.write_text("")
    planted.chmod(0o666)
    mine = tmp_path / f"{PREFIX}other-host-4243-0123456789ab.spool"
    mine.write_text("")
    mine.chmod(0o600)
    console = FakeConsole()
    backend = make(console, tmp_path)
    assert backend._spool is not None
    backend._spool.current()  # starts the sender, which adopts leftovers at once
    deadline = time.monotonic() + 10
    while mine.exists() and time.monotonic() < deadline:
        time.sleep(0.05)
    backend.close()
    assert not mine.exists()
    assert planted.exists()


def test_a_mixed_leftover_file_is_adopted(tmp_path: Path) -> None:
    writer = FakeConsole()
    writer.decisions_down = writer.events_down = True
    first = make(writer, tmp_path)
    first.check(claims(), "compliance:policy:read", RESOURCE_P1)
    event_id = first.record_event(claims(), "compliance:sync:run", app=APP)
    first.check(claims(), "compliance:policy:read", RESOURCE_P1)
    first.close(timeout=0.2)
    [left] = sorted(tmp_path.glob(f"{PREFIX}*.spool"))
    assert len(left.read_text().splitlines()) == 3

    console = FakeConsole()
    second = make(console, tmp_path)
    assert second._spool is not None
    second._spool.current()  # starts the sender, which adopts leftovers at once
    deadline = time.monotonic() + 10
    while left.exists() and time.monotonic() < deadline:
        time.sleep(0.05)
    second.close()
    assert not left.exists()
    assert len(console.records) == 2
    assert console.event_ids() == [event_id]


def test_the_sender_splits_a_chunk_of_500_by_kind(tmp_path: Path) -> None:
    from avrik_core_platform.authz._sender import Sender

    decisions: list[int] = []
    events: list[int] = []
    spool = SpoolFile(str(tmp_path), 1 << 30)
    assert spool.fd is not None
    lines = b"".join(
        (b'{"kind":"module_event","id":"e%d"}\n' % index) if index % 3 == 0 else (b'{"id":"d%d"}\n' % index)
        for index in range(600)
    )
    with spool.lock:
        spool.size += os.write(spool.fd, lines)
    sender = Sender(
        spool,
        lambda batch, _timeout: decisions.append(len(batch)),
        every=3600,
        send_events=lambda batch, _timeout: events.append(len(batch)),
    )
    sender.flush(time.monotonic() + 5)
    assert sum(decisions) == 400
    assert sum(events) == 200
    assert decisions == [333, 67]  # chunks of 500 lines, split
    assert events == [167, 33]
    sender.stop.set()
    spool.stop_committer()
    spool.release()


# FastAPI.


async def test_fastapi_record_event(tmp_path: Path) -> None:
    from fastapi import Depends, FastAPI

    from avrik_core_platform.fastapi import CorePlatform
    from fakes import Issuer

    console = FakeConsole()
    issuer = Issuer()
    platform = CorePlatform(verifier=issuer.verifier(), authorizer=make(console, tmp_path))
    app = FastAPI()
    platform.install(app)

    @app.post("/sync")
    async def sync(caller: Claims = Depends(platform.caller)) -> dict[str, str]:  # noqa: B008  # pyright: ignore[reportUnusedFunction]
        event_id = await platform.record_event(caller, "compliance:sync:run", app=caller.app, details={"rows": 3})
        return {"id": event_id}

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
        response = await http.post("/sync", headers={"authorization": f"Bearer {issuer.sign()}"})
    assert response.status_code == 200
    await platform.authorizer.aclose()
    [event] = console.events
    assert event["id"] == response.json()["id"]
    assert (event["app"], event["details"]) == (APP, {"rows": 3})


# The details rules beyond the shared cases.


@pytest.mark.parametrize(
    ("value", "text"),
    [
        ({"n": 1.0}, '{"n":1}'),
        ({"n": -0.0}, '{"n":0}'),
        ({"n": 1e21}, '{"n":1e+21}'),
        ({"n": 1e20}, '{"n":100000000000000000000}'),
        ({"n": 1.5e-7}, '{"n":1.5e-7}'),
        ({"n": 0.000001}, '{"n":0.000001}'),
        ({"n": 123.456}, '{"n":123.456}'),
        ({"n": -2.5e300}, '{"n":-2.5e+300}'),
        ({"n": 2**60}, '{"n":1152921504606846976}'),
        ({"b": True, "n": None, "t": (1, "x")}, '{"b":true,"n":null,"t":[1,"x"]}'),
        ({"s": '\x00\x1f\x7f\b\f\n\r\t"\\/'}, '{"s":"\\u0000\\u001f\x7f\\b\\f\\n\\r\\t\\"\\\\/"}'),
    ],
)
def test_canonical_text_is_javascripts(value: dict[str, object], text: str) -> None:
    assert details_problem(value) == (None, text)


@pytest.mark.parametrize(
    "value",
    [
        {"n": float("nan")},
        {"n": float("inf")},
        {1: "x"},
        {"b": b"x"},
        {"s": "\ud800"},
        {"\udfff": 1},
        {"d": datetime.now(UTC)},
        {"big": 10**5000},
    ],
)
def test_values_that_arent_json(value: dict[object, object]) -> None:
    assert details_problem(value) == ("details must hold only JSON values", None)


def test_a_cycle_isnt_json() -> None:
    value: dict[str, object] = {}
    value["self"] = value
    assert details_problem(value) == ("details must hold only JSON values", None)


def test_deep_nesting_is_refused_without_exhausting_the_stack() -> None:
    value: object = 1
    for _ in range(100_000):
        value = [value]
    assert details_problem({"a": value}) == ("details are larger than 16384 bytes", None)
    shallow: object = 1
    for _ in range(3000):
        shallow = [shallow]
    assert details_problem({"a": shallow}) == ("details are nested more than 5 levels", None)


def test_names_and_values() -> None:
    for name in ("secret", "apiKey", "token_hash", "emailKey", "PASSWORD", "my-credentials", "Tokens"):
        assert sensitive_name(name), name
    for name in ("keyId", "tokenId", "keys_count", "monkey", "", "___"):
        assert not sensitive_name(name), name
    assert looks_like_credential("acb_abcd1234_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n")
    assert not looks_like_credential("acb_abcd1234_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")
    # JSON.parse refuses NaN, so a header holding it isn't a token's.
    import base64

    header = base64.urlsafe_b64encode(b'{"alg":"x","n":NaN}').decode().rstrip("=")
    assert not looks_like_credential(f"{header}.abcd.efgh")
    header = base64.urlsafe_b64encode(b'{"alg":"x"}').decode().rstrip("=")
    assert looks_like_credential(f"x {header}.abcd.")
    assert not looks_like_credential(f"x.{header}.abcd.")
