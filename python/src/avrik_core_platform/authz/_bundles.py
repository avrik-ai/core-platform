"""Each org's bundle: fetched on first use, revalidated in the background, shared by every check (research R7).

Go's semantics after the 2026-11-11 review:
- A bundle within ``refresh`` of its last successful fetch is **fresh**; one due for refresh but within ``max_stale``
  is used at once while a background fetch runs; one older than ``max_stale``, or none, makes the check wait for a
  fetch, at most ``wait`` seconds, and deny if it fails.
- Every check for an org shares one fetch. A check that joined a fetch started before its bundle went stale waits
  for one more, at most.
- The background loop revalidates at most 8 orgs at once, and drops orgs nobody asked about for an hour.
- Once ``licensingRefreshAt`` passes, the bundle is fetched whole, without ``If-None-Match``.
"""

from __future__ import annotations

import asyncio
import concurrent.futures
import json
import logging
import threading
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx

from .. import _background, _http, _telemetry
from ._bundle import BundleError, Snapshot

logger = logging.getLogger("avrik_core_platform")

REFRESH_WORKERS = 8
FETCH_WORKERS = 32
IDLE = 3600.0
MAX_BUNDLE_BYTES = 64 << 20


class Unusable(Exception):
    """No usable bundle: the check denies with this reason."""


@dataclass(frozen=True)
class _Fetched:
    status: int  # 200, 304 or 404
    snapshot: Snapshot | None = None
    etag: str = ""


class _Entry:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.snapshot: Snapshot | None = None
        self.etag = ""
        self.fetched: float | None = None  # monotonic time of the last successful fetch or revalidation
        self.used = 0.0
        self.inflight: concurrent.futures.Future[None] | None = None


class Bundles:
    def __init__(
        self,
        base_url: str,
        credential: str,
        http: _http.HttpClient,
        refresh: float,
        max_stale: float,
        clock: Callable[[], float] = time.monotonic,
        wall: Callable[[], datetime] = lambda: datetime.now(UTC),
        source: Any = None,
    ) -> None:
        self._source = source
        self._url = f"{base_url}{_http.API}/authz/bundles/"
        self._credential = credential
        self._http = http
        self.refresh = refresh
        self.max_stale = max_stale
        self.clock = clock
        self.wall = wall
        self._lock = threading.Lock()
        self._orgs: dict[str, _Entry] = {}
        self._generation = -1
        self._fetches: concurrent.futures.ThreadPoolExecutor | None = None
        self._stop = threading.Event()
        self._closed = False
        _background.reset_after_fork(self)

    def _after_fork(self) -> None:
        """The parent's fetches, refresh loop and locks don't exist in the child: start again on first use."""
        self._lock = threading.Lock()
        self._orgs = {}
        self._fetches = None
        self._generation = -1
        self._stop = threading.Event()

    # Per-process state: a forked child starts its own executor and loop, and drops its parent's fetches.
    def _started(self) -> concurrent.futures.ThreadPoolExecutor:
        generation = _background.generation()
        fetches = self._fetches
        if self._generation == generation and fetches is not None:
            return fetches
        with self._lock:
            if self._generation != generation or self._fetches is None:
                self._generation = generation
                self._fetches = _background.executor("bundles", FETCH_WORKERS)
                self._stop = threading.Event()
                stop = self._stop
                _background.start_thread("refresh", lambda: self._loop(stop))
            return self._fetches

    def _entry(self, org: str) -> _Entry:
        self._started()
        with self._lock:
            entry = self._orgs.get(org)
            if entry is None:
                entry = _Entry()
                self._orgs[org] = entry
            entry.used = self.clock()
            return entry

    def _unusable(self, entry: _Entry) -> bool:
        return entry.fetched is None or self.clock() - entry.fetched > self.max_stale

    def snapshot(self, org: str, wait: float) -> Snapshot:
        """A fresh-enough bundle for the org, waiting at most ``wait`` seconds for a fetch. Raises ``Unusable``."""
        entry = self._entry(org)
        deadline = self.clock() + wait
        for _ in range(2):
            with entry.lock:
                if not self._unusable(entry):
                    break
                future = self._refresh(org, entry)
            try:
                future.result(timeout=max(deadline - self.clock(), 0.0))
            except concurrent.futures.TimeoutError:
                raise Unusable(f"org {org}'s bundle couldn't be loaded within {wait:g} s") from None
            except concurrent.futures.CancelledError:
                raise Unusable("the authorizer is closed") from None
        return self._settle(org, entry)

    async def snapshot_async(self, org: str, wait: float) -> Snapshot:
        """``snapshot`` for async code: waiting for a fetch never blocks the event loop."""
        entry = self._entry(org)
        deadline = self.clock() + wait
        for _ in range(2):
            with entry.lock:
                if not self._unusable(entry):
                    break
                future = self._refresh(org, entry)
            try:
                await asyncio.wait_for(
                    asyncio.shield(_background.await_future(future)), timeout=max(deadline - self.clock(), 0.0)
                )
            except TimeoutError:
                raise Unusable(f"org {org}'s bundle couldn't be loaded within {wait:g} s") from None
            except (concurrent.futures.CancelledError, asyncio.CancelledError):
                if future.cancelled():
                    raise Unusable("the authorizer is closed") from None
                raise
        return self._settle(org, entry)

    def _settle(self, org: str, entry: _Entry) -> Snapshot:
        with entry.lock:
            if entry.fetched is not None and not self._unusable(entry) and self.clock() - entry.fetched > self.refresh:
                self._refresh(org, entry)
            if entry.fetched is None:
                raise Unusable(f"no bundle for org {org} yet")
            if self._unusable(entry):
                raise Unusable(f"org {org}'s bundle is more than {self.max_stale:g} s old")
            if entry.snapshot is None:
                raise Unusable(f"org {org} doesn't exist")
            return entry.snapshot

    def _refresh(self, org: str, entry: _Entry) -> concurrent.futures.Future[None]:
        """Starts a fetch unless one is running. Callers hold ``entry.lock``; the fetch runs without it."""
        if entry.inflight is not None:
            return entry.inflight
        etag, current = entry.etag, entry.snapshot
        future = self._started().submit(self._fetch_into, org, entry, etag, current)
        entry.inflight = future
        return future

    def _fetch_into(self, org: str, entry: _Entry, etag: str, current: Snapshot | None) -> None:
        try:
            result = self._fetch(org, etag, current)
        except Exception as error:
            with entry.lock:
                entry.inflight = None
            _telemetry.refresh_failed()
            logger.warning("avrik_core_platform: refreshing org %s's bundle failed: %s", org, error)
            return
        with entry.lock:
            entry.inflight = None
            if result.status == 200:
                entry.snapshot, entry.etag = result.snapshot, result.etag
            elif result.status == 404:
                entry.snapshot, entry.etag = None, ""
            entry.fetched = self.clock()

    def _fetch(self, org: str, etag: str, current: Snapshot | None) -> _Fetched:
        if self._source is not None:
            status, snapshot, version = self._source.fetch(org, etag)
            return _Fetched(status, snapshot, version)
        headers = {"authorization": f"Bearer {self._credential}"}
        # A bundle whose licensing terms change by time (feature 009) is fetched whole once that time passes: the
        # version, and so the ETag, doesn't change then.
        due = (
            current is not None
            and current.licensing_refresh_at is not None
            and self.wall() >= current.licensing_refresh_at
        )
        if etag and not due:
            headers["if-none-match"] = etag
        try:
            response = self._http.get(self._url + org, headers=headers)
        except httpx.HTTPError as error:
            raise ConnectionError(f"the console couldn't be reached: {type(error).__name__}") from None
        if response.status_code in (304, 404):
            return _Fetched(response.status_code)
        if response.status_code != 200:
            raise ConnectionError(f"the console answered {response.status_code}")
        if len(response.content) > MAX_BUNDLE_BYTES:
            raise BundleError("the bundle is larger than 64 MB")
        try:
            snapshot = Snapshot(json.loads(response.content))
        except (ValueError, TypeError, AttributeError) as error:
            raise BundleError(f"the bundle couldn't be read: {error}") from None
        return _Fetched(200, snapshot, response.headers.get("etag", ""))

    def _loop(self, stop: threading.Event) -> None:
        slots = threading.Semaphore(REFRESH_WORKERS)
        while not stop.wait(self.refresh):
            now = self.clock()
            with self._lock:
                for org in [org for org, entry in self._orgs.items() if now - entry.used > IDLE]:
                    del self._orgs[org]  # fetched again on next use
                orgs = list(self._orgs.items())
            # A few at a time, so many orgs don't flood the console, and a slow one doesn't hold up the rest.
            for org, entry in orgs:
                while not slots.acquire(timeout=0.5):
                    if stop.is_set():
                        return
                if stop.is_set():
                    slots.release()
                    return
                with entry.lock:
                    future = self._refresh(org, entry)
                future.add_done_callback(lambda _: slots.release())

    def ages(self) -> Iterable[tuple[str, float]]:
        """Seconds since each org's last successful refresh, for the bundle age metric (SC-009)."""
        now = self.clock()
        with self._lock:
            entries = list(self._orgs.items())
        return [(org, now - entry.fetched) for org, entry in entries if entry.fetched is not None]

    def close(self) -> None:
        self._stop.set()
        fetches = self._fetches
        if fetches is not None and self._generation == _background.generation():
            fetches.shutdown(wait=False, cancel_futures=True)
