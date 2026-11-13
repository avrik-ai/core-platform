"""Background work: per process, reset after fork, closed at exit, awaited without blocking (task T009)."""

from __future__ import annotations

import asyncio
import concurrent.futures
import os
import subprocess
import sys
import textwrap
import threading
import time

from avrik_core_platform import _background


def test_a_forked_child_starts_its_own() -> None:
    parent_generation = _background.generation()
    parent_pid = _background.pid()
    read, write = os.pipe()
    child = os.fork()
    if child == 0:  # pragma: no cover - runs in the child
        os.close(read)
        ok = _background.generation() == parent_generation + 1 and _background.pid() == os.getpid()
        started = threading.Event()
        _background.start_thread("child-test", started.set)
        ok = ok and started.wait(2)
        os.write(write, b"1" if ok else b"0")
        os._exit(0)
    os.close(write)
    answer = os.read(read, 1)
    os.waitpid(child, 0)
    assert answer == b"1"
    assert _background.generation() == parent_generation
    assert _background.pid() == parent_pid


def test_atexit_closes_what_is_open(tmp_path: object) -> None:
    program = textwrap.dedent(
        """
        from avrik_core_platform import _background

        class Thing:
            def close(self, timeout=5.0):
                print("closed", timeout)

        thing = Thing()
        _background.register_close(thing)
        """
    )
    result = subprocess.run([sys.executable, "-c", program], capture_output=True, text=True, check=True)
    assert result.stdout.strip() == "closed 5.0"


def test_unregistered_things_are_not_closed() -> None:
    program = textwrap.dedent(
        """
        from avrik_core_platform import _background

        class Thing:
            def close(self, timeout=5.0):
                print("closed")

        thing = Thing()
        _background.register_close(thing)
        _background.unregister_close(thing)
        """
    )
    result = subprocess.run([sys.executable, "-c", program], capture_output=True, text=True, check=True)
    assert result.stdout == ""


async def test_awaiting_a_thread_future_keeps_the_loop_running() -> None:
    future: concurrent.futures.Future[str] = concurrent.futures.Future()

    def complete() -> None:
        time.sleep(0.2)
        future.set_result("done")

    threading.Thread(target=complete).start()
    ticks = 0

    async def tick() -> None:
        nonlocal ticks
        while not future.done():
            ticks += 1
            await asyncio.sleep(0.01)

    result, _ = await asyncio.gather(_background.await_future(future), tick())
    assert result == "done"
    assert ticks >= 5
