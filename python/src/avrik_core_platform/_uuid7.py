"""UUIDv7 decision record ids (RFC 9562), time-ordered within this process (research R9).

``uuid.uuid7`` arrives in Python 3.14; the package supports 3.12 and 3.13. Within one millisecond the 12-bit
``rand_a`` field counts up from a random start (RFC 9562 method 1), so ids made in the same millisecond still sort in
the order they were made.
"""

from __future__ import annotations

import os
import threading
import time

_lock = threading.Lock()
_last_ms = -1
_counter = 0


def _after_fork() -> None:
    global _lock
    _lock = threading.Lock()


os.register_at_fork(after_in_child=_after_fork)


def uuid7(now_ns: int | None = None) -> str:
    global _last_ms, _counter
    ms = (time.time_ns() if now_ns is None else now_ns) // 1_000_000
    with _lock:
        if ms > _last_ms:
            _last_ms = ms
            _counter = int.from_bytes(os.urandom(2)) & 0x7FF  # leave room to count up
        else:
            # Same millisecond, or the clock went back: keep the last time and count, borrowing a millisecond on wrap.
            ms = _last_ms
            _counter += 1
            if _counter > 0xFFF:
                _last_ms += 1
                ms = _last_ms
                _counter = 0
        counter = _counter
    rand_b = int.from_bytes(os.urandom(8)) & ((1 << 62) - 1)
    value = (ms & ((1 << 48) - 1)) << 80 | 0x7 << 76 | counter << 64 | 0b10 << 62 | rand_b
    text = f"{value:032x}"
    return f"{text[:8]}-{text[8:12]}-{text[12:16]}-{text[16:20]}-{text[20:]}"
