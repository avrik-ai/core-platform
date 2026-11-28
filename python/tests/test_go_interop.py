"""Go and Python processes share a spool folder: each delivers the other's leftover files (research R5, task T038)."""

from __future__ import annotations

import json
import shutil
import subprocess
import time
from datetime import UTC, datetime
from pathlib import Path

import pytest

from avrik_core_platform.authz import Authorizer
from avrik_core_platform.authz._events import CheckedEvent, EventResource, details_problem, event_line
from avrik_core_platform.authz._records import DecisionItem, DecisionRecord, rfc3339
from avrik_core_platform.authz._spool import PREFIX, SpoolFile
from fakes import BASE, CREDENTIAL, FakeConsole
from fixtures import DATA, REPO
from test_records import ORG, sample_records

GO_SAMPLE = DATA / "go-spool-sample.spool"


def test_python_delivers_a_spool_file_go_left(tmp_path: Path) -> None:
    leftover = tmp_path / f"{PREFIX}go-host-4242-0123456789ab.spool"
    shutil.copy(GO_SAMPLE, leftover)
    leftover.chmod(0o600)  # as both SDKs create their spool files
    console = FakeConsole()
    a = Authorizer(BASE, CREDENTIAL, spool_dir=str(tmp_path), http=console.http())
    assert a._spool is not None
    a._spool.current()  # starts the sender, which adopts leftovers at once
    deadline = time.monotonic() + 10
    while leftover.exists() and time.monotonic() < deadline:
        time.sleep(0.05)
    a.close()
    expected = [json.loads(line)["id"] for line in GO_SAMPLE.read_text().splitlines()]
    assert console.record_ids() == expected
    assert not leftover.exists()


def test_the_python_line_format_is_gos() -> None:
    assert GO_SAMPLE.read_text().splitlines() == [record.to_json() for record in sample_records()]


@pytest.mark.skipif(shutil.which("go") is None, reason="Go isn't installed; the CI go job runs the Go side")
def test_go_delivers_a_spool_file_python_left(tmp_path: Path) -> None:
    spool = SpoolFile(str(tmp_path), 1 << 20)
    futures = [spool.submit(record) for record in sample_records()]
    for future in futures:
        future.result(5)
    spool.stop_committer()
    spool.release()  # unlocks and keeps the file: its records were never sent
    assert len(list(tmp_path.glob(f"{PREFIX}*.spool"))) == 1
    result = subprocess.run(
        ["go", "run", "./authz/internal/e2e", "-adopt", str(tmp_path)],
        cwd=REPO / "go",
        capture_output=True,
        text=True,
        timeout=300,
        check=True,
    )
    answer = json.loads(result.stdout.strip().splitlines()[-1])
    assert answer["phase"] == "adopted"
    assert answer["ids"] == [record.id for record in sample_records()]
    assert list(tmp_path.glob(f"{PREFIX}*.spool")) == []  # delivered and removed; Go removed its own empty file


# Module events (feature 011): Go's sample file, written by `go run ./authz/internal/e2e -write-events-sample`.

GO_EVENTS_SAMPLE = DATA / "go-events-sample.spool"


def _parse_at(text: str) -> tuple[datetime, str | None]:
    """Go's RFC3339Nano time, and the text itself when its fraction is finer than Python's microseconds."""
    seconds, _, fraction = text.removesuffix("Z").partition(".")
    at = datetime.strptime(seconds, "%Y-%m-%dT%H:%M:%S").replace(tzinfo=UTC)
    at = at.replace(microsecond=int(fraction[:6].ljust(6, "0"))) if fraction else at
    return at, (text if len(fraction) > 6 else None)


def _python_line(go_line: bytes) -> bytes:
    """The line Python writes for the event or decision a Go line holds, built from its decoded fields."""
    value = json.loads(go_line)
    at, nanoseconds = _parse_at(value["at"])
    if value.get("kind") == "module_event":
        problem, canonical = details_problem(value["details"])
        assert problem is None, problem
        assert canonical is not None
        raw = value.get("resource")
        resource = EventResource(raw["type"], raw.get("id", "")) if raw is not None else None
        principal = value.get("principal")
        line = event_line(
            event_id=value["id"],
            event=CheckedEvent(value["action"].split(":", 1)[0], value["org"], value.get("app"), canonical),
            at=at,
            principal=(principal["type"], principal["id"]) if principal is not None else None,
            action=value["action"],
            resource=resource,
        )
    else:
        items = tuple(
            DecisionItem(
                item["resource"]["type"],
                item["resource"]["id"],
                item["decision"] == "allow",
                tuple(item["policies"]),
                item.get("error", ""),
            )
            for item in value.get("items", [])
        )
        record = DecisionRecord(
            id=value["id"],
            org_id=value["org"],
            app_id=value.get("app") or "",
            at=at,
            principal_type=value["principal"]["type"],
            principal_id=value["principal"]["id"],
            action=value["action"],
            resource_type=value["resource"]["type"],
            resource_id=value["resource"].get("id", ""),
            allowed=value["decision"] == "allow",
            policies=tuple(value["policies"]),
            error=value.get("error", ""),
            items=items,
        )
        line = record.to_json().encode() + b"\n"
    if nanoseconds is not None:  # Python times hold microseconds; the format itself is held to Go's above
        line = line.replace(f'"at":"{rfc3339(at)}"'.encode(), f'"at":"{nanoseconds}"'.encode(), 1)
    return line


def test_python_writes_gos_event_lines() -> None:
    if not GO_EVENTS_SAMPLE.exists():
        pytest.skip(f"{GO_EVENTS_SAMPLE.name} hasn't been written by go/authz/internal/e2e -write-events-sample")
    lines = GO_EVENTS_SAMPLE.read_bytes().splitlines(keepends=True)
    assert any(json.loads(line).get("kind") == "module_event" for line in lines)
    for line in lines:
        assert _python_line(line) == line


@pytest.mark.skipif(shutil.which("go") is None, reason="Go isn't installed; the CI go job runs the Go side")
def test_go_delivers_a_mixed_spool_file_python_left(tmp_path: Path) -> None:
    """Decisions and module events in one Python file: Go splits it by kind and posts each to its route."""
    events = [
        event_line(
            event_id=f"019a8a3e-6c00-7000-8000-0000000001{index:02d}",
            event=CheckedEvent("compliance", ORG, None, details_problem({"i": index})[1] or "{}"),
            at=datetime(2026, 11, 14, 10, 0, index, tzinfo=UTC),
            principal=None,
            action="compliance:sync:run",
            resource=None,
        )
        for index in range(3)
    ]
    records = sample_records()
    spool = SpoolFile(str(tmp_path), 1 << 20)
    futures = [spool.submit(records[0]), spool.submit_line(events[0]), spool.submit_line(events[1])]
    futures += [spool.submit(record) for record in records[1:]] + [spool.submit_line(events[2])]
    for future in futures:
        future.result(5)
    spool.stop_committer()
    spool.release()
    result = subprocess.run(
        ["go", "run", "./authz/internal/e2e", "-adopt", str(tmp_path)],
        cwd=REPO / "go",
        capture_output=True,
        text=True,
        timeout=300,
        check=True,
    )
    answer = json.loads(result.stdout.strip().splitlines()[-1])
    assert answer["phase"] == "adopted"
    assert answer["ids"] == [record.id for record in records]
    assert answer["eventIds"] == [json.loads(line)["id"] for line in events]
    assert list(tmp_path.glob(f"{PREFIX}*.spool")) == []
