"""The console's signing keys, cached (FR-006, research R8).

Refreshed every ``refresh`` seconds on a background timer, keeping the last good set when the console can't be
reached. A token naming a key the set doesn't have refetches it, at most once every 10 seconds however many such
tokens arrive, so a rotated key verifies without waiting for the timer.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from collections.abc import Callable
from typing import Any

import jwt

from .. import _background, _http

logger = logging.getLogger("avrik_core_platform")

UNKNOWN_KEY_REFETCH = 10.0


class KeyCache:
    def __init__(
        self,
        url: str,
        http: _http.HttpClient,
        refresh: float,
        clock: Callable[[], float] = time.monotonic,
        source: Callable[[], bytes] | None = None,
    ):
        self._url = url
        self._source = source
        self._http = http
        self._refresh = refresh
        self._clock = clock
        self._lock = threading.Lock()
        self._fetch_lock = threading.Lock()
        self._keys: dict[str, jwt.PyJWK] = {}
        self._loaded = False
        self._last_unknown_fetch: float | None = None
        self._last_cold_fetch: float | None = None
        self._timer_generation = -1
        self._stop = threading.Event()
        _background.reset_after_fork(self)

    def _after_fork(self) -> None:
        self._lock = threading.Lock()
        self._fetch_lock = threading.Lock()
        self._timer_generation = -1  # the parent's timer thread doesn't exist here; start one on next use

    def get(self, kid: str) -> jwt.PyJWK | None:
        """The key a token names: from the cache, or after one rate-limited refetch."""
        self._ensure_timer()
        with self._lock:
            key = self._keys.get(kid)
            loaded = self._loaded
        if key is not None:
            return key
        if not loaded:
            # Until the first set loads, one fetch every few seconds, not one per request: with the console down,
            # each fetch waits for its timeout, and requests nobody authenticated would tie up every worker.
            now = self._clock()
            with self._lock:
                recent = self._last_cold_fetch is not None and now - self._last_cold_fetch < UNKNOWN_KEY_REFETCH
                if not recent:
                    self._last_cold_fetch = now
            if recent:
                with self._fetch_lock:  # a fetch already under way answers this request too
                    pass
            else:
                self.fetch(unless_loaded=True)
            with self._lock:
                return self._keys.get(kid)
        now = self._clock()
        with self._lock:
            if self._last_unknown_fetch is not None and now - self._last_unknown_fetch < UNKNOWN_KEY_REFETCH:
                return None
            self._last_unknown_fetch = now
        self.fetch()
        with self._lock:
            return self._keys.get(kid)

    def has(self, kid: str) -> bool:
        with self._lock:
            return kid in self._keys

    @property
    def loaded(self) -> bool:
        with self._lock:
            return self._loaded

    def fetch(self, unless_loaded: bool = False) -> bool:
        """Fetches the set; on failure keeps the last good one. One fetch at a time."""
        with self._fetch_lock:
            if unless_loaded and self.loaded:
                return True
            try:
                if self._source is not None:
                    content = self._source()
                else:
                    response = self._http.get(self._url)
                    if response.status_code != 200:
                        raise ValueError(f"HTTP {response.status_code}")
                    content = response.content
                data: Any = json.loads(content[: 1 << 20])
                keys: dict[str, jwt.PyJWK] = {}
                for entry in data.get("keys", []) if isinstance(data, dict) else []:
                    if not isinstance(entry, dict) or not entry.get("kid"):
                        continue
                    try:
                        keys[str(entry["kid"])] = jwt.PyJWK(entry, algorithm="EdDSA")
                    except (jwt.PyJWKError, jwt.InvalidKeyError):
                        continue  # a key of another kind can't verify EdDSA tokens
            except Exception as error:
                # Whatever the source raised, a database driver's errors included: the last good set stays, and the
                # refresh thread lives to try again. An error escaping here would end that thread for good, leaving
                # a removed signing key trusted until the process restarts.
                logger.warning(
                    "avrik_core_platform: fetching the console's signing keys failed: %s: %s",
                    type(error).__name__,
                    error,
                )
                return False
            with self._lock:
                self._keys = keys
                self._loaded = True
            return True

    def _ensure_timer(self) -> None:
        if self._timer_generation == _background.generation() or self._stop.is_set():
            return
        with self._lock:
            if self._timer_generation == _background.generation():
                return
            self._timer_generation = _background.generation()
            self._stop = threading.Event()
            stop = self._stop
        _background.start_thread("keys", lambda: self._run(stop))

    def _run(self, stop: threading.Event) -> None:
        while not stop.wait(self._refresh):
            self.fetch()

    def close(self) -> None:
        self._stop.set()
