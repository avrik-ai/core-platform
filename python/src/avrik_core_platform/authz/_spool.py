"""The decision spool: each process's durable file of records waiting for delivery (FR-015 to FR-020, research R9).

Module events (feature 011) share the file, its limit and its set-aside file, one line each with
``"kind":"module_event"``.

Ported from go/authz/audit.go after PR #10, with the same file names, line format and locking, so Go and Python
processes can share a folder and deliver each other's leftover files:

- Each process writes ``core-platform-authz-<host>-<pid>-<random>.spool``, holding an exclusive ``flock`` on it.
- ``record`` returns once the line is on disk: a committer thread takes every record waiting, writes them, and calls
  ``fsync`` once for all of them (group commit).
- Waiting and set-aside bytes together count toward ``spool_max``; past it, records are refused and checks deny.
- A forked child starts its own file; it never writes to, unlocks or sends its parent's.
"""

from __future__ import annotations

import concurrent.futures
import contextlib
import fcntl
import logging
import os
import queue
import secrets
import socket
import threading
from dataclasses import dataclass, field
from pathlib import Path

from .. import _background
from ._records import DecisionRecord

logger = logging.getLogger("avrik_core_platform")

PREFIX = "core-platform-authz-"
DEFAULT_MAX = 100 << 20


class SpoolError(Exception):
    """A record couldn't be made durable; the check denies with this reason."""


def temporary_filesystem(directory: str) -> bool:
    """Whether the folder is on tmpfs, whose records are lost with the machine (Linux, from /proc/mounts)."""
    try:
        mounts = Path("/proc/mounts").read_text().splitlines()
    except OSError:
        return False
    target = os.path.realpath(directory)
    best, kind = "", ""
    for line in mounts:
        parts = line.split()
        if len(parts) < 3:
            continue
        point = parts[1].replace("\\040", " ")
        inside = target == point or target.startswith(point.rstrip("/") + "/")
        if inside and len(point) >= len(best):
            best, kind = point, parts[2]
    return kind == "tmpfs"


def read_lines(fd: int, offset: int) -> tuple[list[bytes], int]:
    """The complete lines in a file after ``offset``, without their newlines, and where they end."""
    lines: list[bytes] = []
    end = offset
    pending = b""
    position = offset
    while True:
        chunk = os.pread(fd, 1 << 20, position)
        if not chunk:
            break
        position += len(chunk)
        pending += chunk
        *complete, pending = pending.split(b"\n")
        for line in complete:
            lines.append(line)
            end += len(line) + 1
    return lines, end


def append_lines(path: str, lines: list[bytes]) -> int:
    """Appends lines to a file, fsyncs it, and returns the bytes written."""
    fd = os.open(path, os.O_CREAT | os.O_WRONLY | os.O_APPEND, 0o600)
    written = 0
    try:
        for line in lines:
            written += os.write(fd, line + b"\n")
        os.fsync(fd)
    finally:
        os.close(fd)
    return written


@dataclass
class _Pending:
    line: bytes
    done: concurrent.futures.Future[None] = field(default_factory=concurrent.futures.Future[None])


class SpoolFile:
    """One process's spool file and its committer. Made on first use in each process."""

    def __init__(self, directory: str, max_bytes: int) -> None:
        self.directory = directory
        self.max = max_bytes
        host = socket.gethostname().replace("/", "_").replace(" ", "_")
        self.path = os.path.join(directory, f"{PREFIX}{host}-{os.getpid()}-{secrets.token_hex(6)}.spool")
        self.lock = threading.Lock()  # guards writes, size, sent, aside and aside_seen
        self.flush_lock = threading.Lock()  # one flush at a time; it sends without holding ``lock``
        self.size = 0
        self.sent = 0
        self.aside = 0
        self.aside_seen: set[bytes] = set()
        self.syncs = 0
        self.fd: int | None = None
        self.failed: str | None = None
        self.closed = False
        self.queue: queue.SimpleQueue[_Pending | None] = queue.SimpleQueue()
        with contextlib.suppress(OSError):
            self.aside = os.stat(self.path + ".rejected").st_size
        try:
            fd = os.open(self.path, os.O_CREAT | os.O_RDWR | os.O_APPEND, 0o600)
        except OSError as error:
            # The spool can't be written: every decision denies until it can (FR-015).
            self.failed = f"the decision spool {directory} can't be written: {error.strerror or error}"
            logger.error("avrik_core_platform: %s", self.failed)
            return
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
        except OSError as error:
            os.close(fd)
            self.failed = f"the spool file can't be locked: {error.strerror or error}"
            logger.error("avrik_core_platform: %s", self.failed)
            return
        self.fd = fd
        if temporary_filesystem(directory):
            logger.warning(
                "avrik_core_platform: the decision spool %s is on a temporary filesystem; records there are lost "
                "with the machine. Use persistent storage (docs/python.md).",
                directory,
            )
        self.committer = _background.start_thread("spool", self._commit_loop)

    def submit(self, record: DecisionRecord) -> concurrent.futures.Future[None]:
        return self.submit_line(record.to_json().encode() + b"\n")

    def submit_line(self, line: bytes) -> concurrent.futures.Future[None]:
        """Queues one spool line, ending in its newline: a decision record or a module event (feature 011)."""
        pending = _Pending(line)
        if self.failed is not None:
            pending.done.set_exception(SpoolError(self.failed))
        elif self.closed:
            pending.done.set_exception(SpoolError("the decision spool is closed"))
        else:
            self.queue.put(pending)
        return pending.done

    def _commit_loop(self) -> None:
        """The group commit: takes every record waiting, writes them, fsyncs once, and answers them all."""
        while True:
            first = self.queue.get()
            if first is None:
                return
            batch = [first]
            stop = False
            while True:
                try:
                    following = self.queue.get_nowait()
                except queue.Empty:
                    break
                if following is None:
                    stop = True
                    break
                batch.append(following)
            self._commit(batch)
            if stop:
                return

    def _commit(self, batch: list[_Pending]) -> None:
        error: BaseException | None = None
        refused: dict[int, SpoolError] = {}
        written = False
        with self.lock:
            assert self.fd is not None
            for index, pending in enumerate(batch):
                if self.size + self.aside + len(pending.line) > self.max:
                    reason = "the console can't be reached"
                    if self.aside > self.size:
                        reason = (
                            f"the console refused the records in {self.path}.rejected; "
                            "review them, then remove the file"
                        )
                    refused[index] = SpoolError(f"the decision spool is full because {reason}")
                    continue
                try:
                    os.write(self.fd, pending.line)
                except OSError as failure:
                    error = SpoolError(f"the decision couldn't be written to the spool: {failure.strerror or failure}")
                    break
                self.size += len(pending.line)
                written = True
            if error is None and written:
                try:
                    os.fsync(self.fd)
                    self.syncs += 1
                except OSError as failure:
                    error = SpoolError(f"the spool couldn't be flushed to disk: {failure.strerror or failure}")
        for index, pending in enumerate(batch):
            if index in refused:
                pending.done.set_exception(refused[index])
            elif error is not None:
                pending.done.set_exception(error)
            else:
                pending.done.set_result(None)

    def sizes(self) -> tuple[int, int]:
        """Waiting and set-aside bytes, for the spool size metric."""
        with self.lock:
            return self.size - self.sent, self.aside

    def stop_committer(self) -> None:
        self.closed = True
        if self.fd is not None:
            self.queue.put(None)
            self.committer.join(5.0)

    def release(self) -> None:
        """Unlocks and closes the file, and removes it when every record was delivered."""
        if self.fd is None:
            return
        with self.lock:
            empty = self.size == 0
        try:
            fcntl.flock(self.fd, fcntl.LOCK_UN)
        finally:
            os.close(self.fd)
            self.fd = None
        if empty:
            with contextlib.suppress(OSError):
                os.remove(self.path)

    def abandon_inherited(self) -> None:
        """In a forked child: closes the parent's descriptor without unlocking it, which would unlock the parent's."""
        if self.fd is not None:
            with contextlib.suppress(OSError):
                os.close(self.fd)
            self.fd = None
