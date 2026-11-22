"""The spool: durable before a check returns, group commit, limits, workers and leftovers (FR-015 to FR-020, T036)."""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import textwrap
import threading
import time
from pathlib import Path

import pytest

from avrik_core_platform.authz import Authorizer, Resource
from avrik_core_platform.authz._spool import PREFIX, temporary_filesystem
from fakes import APP, BASE, CREDENTIAL, FakeConsole, claims

RESOURCE = Resource("compliance::Policy", "p1", APP)


def make(console: FakeConsole, directory: Path, **options: object) -> Authorizer:
    return Authorizer(BASE, CREDENTIAL, spool_dir=str(directory), http=console.http(), **options)  # pyright: ignore[reportArgumentType]


def spool_files(directory: Path) -> list[Path]:
    return sorted(directory.glob(f"{PREFIX}*.spool"))


def wait_for(condition: object, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if condition():  # type: ignore[operator]
            return
        time.sleep(0.02)
    raise AssertionError("timed out")


def test_a_record_is_on_disk_when_check_returns(tmp_path: Path) -> None:
    console = FakeConsole()
    console.decisions_down = True
    a = make(console, tmp_path)
    decision = a.check(claims(), "compliance:policy:update", RESOURCE)
    assert decision.allowed
    [path] = spool_files(tmp_path)
    [line] = path.read_text().splitlines()
    record = json.loads(line)
    assert (record["action"], record["decision"], record["resource"]["id"]) == (
        "compliance:policy:update",
        "allow",
        "p1",
    )
    a._bundles.close()


def test_concurrent_checks_share_fsyncs(tmp_path: Path) -> None:
    console = FakeConsole()
    console.decisions_down = True
    a = make(console, tmp_path)
    a.check(claims(), "compliance:policy:read", RESOURCE)
    threads = [
        threading.Thread(target=lambda: a.check(claims(), "compliance:policy:read", RESOURCE)) for _ in range(100)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    spool = a._spool
    assert spool is not None
    assert spool.file is not None
    assert len(spool_files(tmp_path)[0].read_text().splitlines()) == 101
    assert spool.file.syncs < 100
    a._bundles.close()


def test_a_full_spool_denies(tmp_path: Path) -> None:
    console = FakeConsole()
    console.decisions_down = True
    a = make(console, tmp_path, spool_max=1500)
    results = [a.check(claims(), "compliance:policy:read", RESOURCE) for _ in range(10)]
    assert results[0].allowed
    denied = [r for r in results if not r.allowed]
    assert denied
    assert denied[0].error is not None
    assert "the decision spool is full because the console can't be reached" in denied[0].error
    a._bundles.close()


def test_an_unwritable_folder_denies_every_check(tmp_path: Path) -> None:
    folder = tmp_path / "read-only"
    folder.mkdir()
    folder.chmod(0o500)
    try:
        if os.access(folder, os.W_OK):
            pytest.skip("running as root: permissions don't apply")
        console = FakeConsole()
        a = make(console, folder)
        for _ in range(3):
            decision = a.check(claims(), "compliance:policy:read", RESOURCE)
            assert not decision.allowed
            assert decision.error is not None
            assert "can't be written" in decision.error
        a.close()
    finally:
        folder.chmod(0o700)


def test_a_temporary_filesystem_is_warned_about(caplog: pytest.LogCaptureFixture) -> None:
    shm = Path("/dev/shm")
    if not shm.is_dir() or not temporary_filesystem(str(shm)):
        pytest.skip("no tmpfs here")
    console = FakeConsole()
    a = make(console, shm)
    a.check(claims(), "compliance:policy:read", RESOURCE)
    assert "temporary filesystem" in caplog.text
    a.close()


def test_delivery_then_close_removes_the_empty_file(tmp_path: Path) -> None:
    console = FakeConsole()
    a = make(console, tmp_path)
    for _ in range(5):
        a.check(claims(), "compliance:policy:read", RESOURCE)
    a.close(timeout=5)
    assert len(console.records) == 5
    assert spool_files(tmp_path) == []


def test_close_leaves_unsent_records_for_the_next_start(tmp_path: Path) -> None:
    console = FakeConsole()
    console.decisions_down = True
    a = make(console, tmp_path)
    a.check(claims(), "compliance:policy:read", RESOURCE)
    a.close(timeout=0.5)
    [left] = spool_files(tmp_path)
    assert len(left.read_text().splitlines()) == 1
    console.decisions_down = False
    b = make(console, tmp_path)
    b.check(claims(), "compliance:policy:read", RESOURCE)  # starts its sender, which delivers the leftover file
    wait_for(lambda: len(console.records) == 2)
    b.close()
    assert spool_files(tmp_path) == []


def test_a_forked_child_writes_its_own_file(tmp_path: Path) -> None:
    console = FakeConsole()
    console.decisions_down = True
    a = make(console, tmp_path)
    a.check(claims(), "compliance:policy:read", RESOURCE)
    parent_file = spool_files(tmp_path)[0]
    read, write = os.pipe()
    child = os.fork()
    if child == 0:  # pragma: no cover - runs in the child
        os.close(read)
        decision = a.check(claims(), "compliance:policy:read", RESOURCE)
        os.write(write, b"1" if decision.allowed else b"0")
        os._exit(0)
    os.close(write)
    answer = os.read(read, 1)
    os.waitpid(child, 0)
    assert answer == b"1"
    files = spool_files(tmp_path)
    assert len(files) == 2
    assert len(parent_file.read_text().splitlines()) == 1
    other = next(f for f in files if f != parent_file)
    assert f"-{child}-" in other.name
    assert len(other.read_text().splitlines()) == 1
    # The parent still holds its lock: its own spool keeps working.
    assert a.check(claims(), "compliance:policy:read", RESOURCE).allowed
    a._bundles.close()


def test_a_killed_process_leaves_a_file_another_delivers_once(tmp_path: Path) -> None:
    """SIGKILL with records waiting: another process delivers each record exactly once."""
    program = textwrap.dedent(
        f"""
        import sys, time
        sys.path.insert(0, {str(Path(__file__).parent)!r})
        from fakes import APP, BASE, CREDENTIAL, FakeConsole, claims
        from avrik_core_platform.authz import Authorizer, Resource
        console = FakeConsole()
        console.decisions_down = True
        a = Authorizer(BASE, CREDENTIAL, spool_dir={str(tmp_path)!r}, http=console.http())
        for _ in range(25):
            assert a.check(claims(), "compliance:policy:read", Resource("compliance::Policy", "p1", APP)).allowed
        print("ready", flush=True)
        time.sleep(60)
        """
    )
    child = subprocess.Popen([sys.executable, "-c", program], stdout=subprocess.PIPE, text=True)
    assert child.stdout is not None
    assert child.stdout.readline().strip() == "ready"
    child.send_signal(signal.SIGKILL)
    child.wait()
    [left] = spool_files(tmp_path)
    ids = [json.loads(line)["id"] for line in left.read_text().splitlines()]
    assert len(ids) == 25
    console = FakeConsole()
    b = make(console, tmp_path)
    b.check(claims(), "compliance:policy:read", RESOURCE)
    wait_for(lambda: len(console.records) == 26)
    b.close()
    delivered = console.record_ids()
    assert len(delivered) == len(set(delivered)) == 26
    assert set(ids) <= set(delivered)
    assert spool_files(tmp_path) == []


async def test_async_checks_dont_wait_on_each_others_writes(tmp_path: Path) -> None:
    import asyncio

    console = FakeConsole()
    a = make(console, tmp_path)
    await a.check_async(claims(), "compliance:policy:read", RESOURCE)
    decisions = await asyncio.gather(*(a.check_async(claims(), "compliance:policy:read", RESOURCE) for _ in range(200)))
    assert all(d.allowed for d in decisions)
    spool = a._spool
    assert spool is not None
    assert spool.file is not None
    assert spool.file.syncs < 200  # writes were grouped
    await a.aclose()
    assert len(console.records) == 201


def test_a_lock_held_at_the_fork_doesnt_stop_the_child(tmp_path: Path) -> None:
    """A parent thread holding the bundles' lock when a worker forks: the child resets its locks and still decides."""
    console = FakeConsole()
    a = make(console, tmp_path)
    a.check(claims(), "compliance:policy:read", RESOURCE)
    holding = threading.Event()
    release = threading.Event()

    def hold() -> None:
        with a._bundles._lock:
            holding.set()
            release.wait(5)

    holder = threading.Thread(target=hold)
    holder.start()
    holding.wait(5)
    read, write = os.pipe()
    child = os.fork()
    if child == 0:  # pragma: no cover - runs in the child
        os.close(read)
        signal.alarm(10)  # a deadlock fails the test instead of hanging it
        decision = a.check(claims(), "compliance:policy:read", RESOURCE)
        os.write(write, b"1" if decision.allowed else b"0")
        os._exit(0)
    os.close(write)
    answer = os.read(read, 1)
    os.waitpid(child, 0)
    release.set()
    holder.join()
    assert answer == b"1"
    a._bundles.close()


def test_a_forked_child_gets_its_own_connections() -> None:
    from avrik_core_platform import _http

    client = _http.ProcessClient()
    parent = client.current()
    read, write = os.pipe()
    child = os.fork()
    if child == 0:  # pragma: no cover - runs in the child
        os.close(read)
        os.write(write, b"1" if client.current() is not parent else b"0")
        os._exit(0)
    os.close(write)
    answer = os.read(read, 1)
    os.waitpid(child, 0)
    assert answer == b"1"
    assert client.current() is parent
    client.close()
