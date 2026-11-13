"""Background threads and executors, started lazily and once per process (research R4, R5).

Nothing here runs at import. A forked child process discards its parent's registry (``os.register_at_fork``), so it
starts its own threads on first use instead of sharing ones that don't exist in it. An ``atexit`` handler closes what's
still open, giving each a bounded time.
"""

from __future__ import annotations

import asyncio
import atexit
import concurrent.futures
import logging
import os
import threading
import weakref
from collections.abc import Callable
from typing import Any, Protocol, TypeVar

logger = logging.getLogger("avrik_core_platform")

T = TypeVar("T")

_DEFAULT_CLOSE_TIMEOUT = 5.0


class Closable(Protocol):
    def close(self, timeout: float = _DEFAULT_CLOSE_TIMEOUT) -> None: ...


class _Registry:
    def __init__(self) -> None:
        self.pid = os.getpid()
        self.lock = threading.Lock()
        self.closables: weakref.WeakSet[Closable] = weakref.WeakSet()  # pyright: ignore[reportInvalidTypeArguments]


_registry = _Registry()
_generation = 0
# Objects whose locks and per-process state must be reset in a forked child, before any thread runs there.
_resettable: weakref.WeakSet[Any] = weakref.WeakSet()
_resettable_lock = threading.Lock()


def _after_fork_in_child() -> None:
    """Runs in the child right after fork, while it has one thread: no lock can be contended yet."""
    global _registry, _generation, _resettable_lock
    _registry = _Registry()
    _generation += 1
    _resettable_lock = threading.Lock()
    for item in list(_resettable):
        try:
            item._after_fork()
        except Exception:  # a reset that fails must not stop the others
            logger.exception("avrik_core_platform: resetting %s after fork failed", type(item).__name__)


os.register_at_fork(after_in_child=_after_fork_in_child)


def reset_after_fork(item: Any) -> None:
    """Calls ``item._after_fork()`` in every forked child: it replaces its locks and drops per-process state, since a
    lock a parent thread held at the fork would stay held in the child forever. Held weakly."""
    with _resettable_lock:
        _resettable.add(item)


def generation() -> int:
    """Increases in each forked child, so per-process state can tell it was inherited and must start again."""
    return _generation


def pid() -> int:
    return _registry.pid


def start_thread(name: str, target: Callable[[], None]) -> threading.Thread:
    """Starts a daemon thread belonging to this process."""
    thread = threading.Thread(target=target, name=f"avrik-core-platform-{name}", daemon=True)
    thread.start()
    return thread


def executor(name: str, workers: int) -> concurrent.futures.ThreadPoolExecutor:
    """A thread pool for this process. Callers keep it, and make a new one after a fork (see ``generation``)."""
    return concurrent.futures.ThreadPoolExecutor(max_workers=workers, thread_name_prefix=f"avrik-core-platform-{name}")


def register_close(closable: Closable) -> None:
    """Closes ``closable`` at interpreter exit if it's still open. Held weakly, so it doesn't keep it alive."""
    with _registry.lock:
        _registry.closables.add(closable)


def unregister_close(closable: Closable) -> None:
    with _registry.lock:
        _registry.closables.discard(closable)


def _close_all() -> None:
    with _registry.lock:
        open_now = list(_registry.closables)
        _registry.closables.clear()
    for closable in open_now:
        try:
            closable.close(_DEFAULT_CLOSE_TIMEOUT)
        except Exception:  # an exit handler must not raise
            logger.exception("avrik_core_platform: closing %r at exit failed", type(closable).__name__)


atexit.register(_close_all)


async def await_future[R](future: concurrent.futures.Future[R]) -> R:
    """Awaits a future that a thread completes, without blocking the event loop."""
    return await asyncio.wrap_future(future)
