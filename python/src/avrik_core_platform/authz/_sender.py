"""Delivering spooled records to the console's audit log (FR-017 to FR-020, research R9), ported from go/authz/audit.go.

Every 2 seconds the sender delivers what's waiting, 500 records per request. It reads lines under the spool's lock and
sends them without it, so writing records never waits on the network. Records the console refuses by index are set
aside once each in ``<spool file>.rejected`` and logged, and the rest are delivered; a refusal that names no record,
like any other failure, is retried. It also delivers, then removes, the files of processes that ended.

Module events (feature 011, research R8) share the spool: each chunk is split by ``kind``, decisions are posted to
``/authz/decisions`` and events to ``/authz/events``, and each answer's refused indexes are mapped back to the chunk's
lines. A console that answers 404 for events, one older than the spooled events, has its chunk's event lines set aside,
so they never hold up decisions.
"""

from __future__ import annotations

import contextlib
import fcntl
import glob
import json
import logging
import os
import stat
import threading
import time
from collections.abc import Callable
from typing import cast

import httpx

from .. import _background, _http, _telemetry
from ._spool import PREFIX, SpoolFile, append_lines, read_lines

logger = logging.getLogger("avrik_core_platform")

BATCH = 500
EVERY = 2.0


EVENT_KIND = "module_event"
NO_EVENTS = "the console doesn't accept module events"


class Refused(Exception):
    """The console refused records as invalid: resending them can never succeed. ``problems`` are (index, reason)."""

    def __init__(self, status: int, problems: list[tuple[int, str]], what: str = "decision records") -> None:
        super().__init__(f"the console refused {what}: {status} {problems}")
        self.problems = problems


class NotAccepted(Exception):
    """The console has no route for these records (404): an older console, which will never take them."""


Send = Callable[[list[bytes], float], None]


def post_decisions(http: _http.HttpClient, base_url: str, credential: str) -> Send:
    return _post(http, f"{base_url}{_http.API}/authz/decisions", credential, "decision records")


def post_events(http: _http.HttpClient, base_url: str, credential: str) -> Send:
    """Posts module events; raises ``NotAccepted`` for a console without the route."""
    return _post(http, f"{base_url}{_http.API}/authz/events", credential, "module events", missing=True)


def _post(http: _http.HttpClient, url: str, credential: str, what: str, missing: bool = False) -> Send:
    def send(lines: list[bytes], timeout: float) -> None:
        body = b'{"records":[' + b",".join(lines) + b"]}"
        try:
            response = http.post(
                url,
                content=body,
                headers={"authorization": f"Bearer {credential}", "content-type": "application/json"},
                timeout=max(min(timeout, _http.TIMEOUT), 0.1),
            )
        except httpx.HTTPError as error:
            raise ConnectionError(f"the console couldn't be reached: {type(error).__name__}") from None
        if response.status_code == 202:
            return
        if missing and response.status_code == 404:
            raise NotAccepted(NO_EVENTS)
        if response.status_code in (400, 422):
            answer = _http.error_body(response)
            if answer.error == "invalid":
                problems: list[tuple[int, str]] = []
                for problem in answer.problems:
                    index = problem.get("index")
                    if isinstance(index, int):
                        problems.append((index, str(problem.get("reason") or "")))
                raise Refused(response.status_code, problems, what)
        detail = response.content[:2048].decode(errors="replace")
        raise ConnectionError(f"the console couldn't take {what}: {response.status_code} {detail}")

    return send


def _own_spool_file(fd: int) -> bool:
    """Whether an open file is one this user's process could have left.

    A regular file, owned by this user, that nobody else can write. In a shared folder such as the system's temporary
    one, anything else may have been put there by another local user to be delivered as this backend's records.
    """
    info = os.fstat(fd)
    return stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o022


class Sender:
    """``send`` posts decisions, and ``send_events`` module events; without it, ``send`` posts both."""

    def __init__(self, spool: SpoolFile, send: Send, every: float = EVERY, send_events: Send | None = None) -> None:
        self.spool = spool
        self.send = send
        self.send_events = send_events or send
        self.every = every
        self.stop = threading.Event()
        self.refused: set[str] = set()
        self.thread = _background.start_thread("sender", self._loop)

    def _loop(self) -> None:
        while True:
            self.adopt(time.monotonic() + 30)
            try:
                self.flush(time.monotonic() + 30)
            except Exception as error:
                _telemetry.delivery_failed()
                logger.warning("avrik_core_platform: audit records couldn't be sent yet: %s", error)
            if self.stop.wait(self.every):
                return

    def flush(self, deadline: float) -> None:
        """Sends what's in this process's spool, and empties the file once every record is delivered or set aside."""
        spool = self.spool
        with spool.flush_lock:
            with spool.lock:
                if spool.fd is None or spool.sent >= spool.size:
                    return
                offset = spool.sent
                lines, _ = read_lines(spool.fd, offset)
            for start in range(0, len(lines), BATCH):
                chunk = lines[start : start + BATCH]
                self.deliver(spool.path, chunk, deadline)
                offset += sum(len(line) + 1 for line in chunk)
                with spool.lock:
                    spool.sent = offset
            with spool.lock:
                if spool.fd is not None and spool.sent == spool.size:  # pyright: ignore[reportUnnecessaryComparison]
                    os.ftruncate(spool.fd, 0)
                    spool.size = spool.sent = 0
                    spool.aside_seen = set()

    def deliver(self, path: str, lines: list[bytes], deadline: float) -> None:
        """Sends records, setting aside any the console refuses as invalid, so one can't hold up the rest (SC-005).

        Decisions go first, then module events; when either fails, the whole chunk is sent again later, and the
        console stores each id once.
        """
        decisions: list[int] = []
        events: list[int] = []
        broken: dict[int, str] = {}
        for index, line in enumerate(lines):
            try:
                value = json.loads(line)
            except ValueError:
                # A line that isn't JSON, such as one cut short by a full disk, would refuse the whole request.
                broken[index] = "the spooled line isn't JSON"
                continue
            is_event = isinstance(value, dict) and cast(dict[str, object], value).get("kind") == EVENT_KIND
            (events if is_event else decisions).append(index)
        if broken:
            self.set_aside(path, lines, broken)
        self._send(path, lines, decisions, self.send, deadline)
        try:
            self._send(path, lines, events, self.send_events, deadline)
        except NotAccepted:
            self.set_aside(path, lines, dict.fromkeys(events, NO_EVENTS))

    def _send(self, path: str, lines: list[bytes], positions: list[int], send: Send, deadline: float) -> None:
        """Sends the lines at ``positions``, setting aside the ones refused by index until the rest are taken."""
        while positions:
            try:
                send([lines[position] for position in positions], deadline - time.monotonic())
                return
            except Refused as refused:
                bad = {positions[index]: reason for index, reason in refused.problems if 0 <= index < len(positions)}
                if not bad:
                    raise
                self.set_aside(path, lines, bad)
                positions = [position for position in positions if position not in bad]

    def set_aside(self, path: str, lines: list[bytes], reasons: dict[int, str]) -> None:
        """Moves the lines at the given indexes to ``<spool file>.rejected``, once each, and logs why."""
        spool = self.spool
        own = path == spool.path
        with spool.lock:
            fresh = [lines[index] for index in sorted(reasons) if not (own and lines[index] in spool.aside_seen)]
        if not fresh:
            return
        written = append_lines(path + ".rejected", fresh)
        if own:
            with spool.lock:
                spool.aside += written
                spool.aside_seen.update(fresh)
        logger.warning(
            "avrik_core_platform: %d audit records can't be sent and are kept in %s.rejected (first reason: %s)",
            len(fresh),
            path,
            reasons[min(reasons)],
        )

    def adopt(self, deadline: float) -> None:
        """Delivers and removes spool files that other, ended processes left behind (their lock is free)."""
        for path in glob.glob(os.path.join(glob.escape(self.spool.directory), f"{PREFIX}*.spool")):
            if path == self.spool.path:
                continue
            try:
                fd = os.open(path, os.O_RDWR | os.O_NOFOLLOW)
            except OSError:
                continue
            try:
                if not _own_spool_file(fd):
                    # Not a file this user's process left: never delivered as this backend's records.
                    if path not in self.refused:
                        self.refused.add(path)
                        logger.warning(
                            "avrik_core_platform: %s isn't a spool file of this user's, or others can write it, "
                            "so it's left alone",
                            path,
                        )
                    continue
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except OSError:
                    continue  # its process is still running
                try:
                    lines, _ = read_lines(fd, 0)
                    for start in range(0, len(lines), BATCH):
                        self.deliver(path, lines[start : start + BATCH], deadline)
                except Exception as error:
                    logger.warning("avrik_core_platform: a leftover spool file couldn't be sent yet: %s", error)
                else:
                    with contextlib.suppress(OSError):
                        os.remove(path)
                finally:
                    with contextlib.suppress(OSError):
                        fcntl.flock(fd, fcntl.LOCK_UN)
            finally:
                os.close(fd)

    def close(self, timeout: float) -> None:
        """Stops the loop, then sends what's spooled within ``timeout``."""
        self.stop.set()
        deadline = time.monotonic() + timeout
        self.thread.join(max(timeout, 0.0))
        try:
            self.flush(deadline)
        except Exception as error:
            logger.warning("avrik_core_platform: audit records stay spooled for the next start: %s", error)
