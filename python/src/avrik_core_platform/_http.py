"""HTTP helpers shared by every client: base URLs, httpx clients, the console's error bodies, and redaction."""

from __future__ import annotations

import json
import threading
from dataclasses import dataclass
from typing import Any

import httpx

from . import _background

TIMEOUT = 15.0
API = "/api/core-platform/v1"


def base_url(url: str) -> str:
    """The console's base URL without a trailing slash. Refuses anything but http and https."""
    trimmed = url.strip().rstrip("/")
    if not trimmed.startswith(("https://", "http://")):
        raise ValueError("base_url must be the console's http(s) URL")
    return trimmed


def client(timeout: float = TIMEOUT) -> httpx.Client:
    return httpx.Client(timeout=timeout, follow_redirects=False, headers={"user-agent": _user_agent()})


class ProcessClient:
    """An ``httpx.Client`` per process: a forked child makes its own, so parent and child never share a connection.

    The SDK uses one when the caller doesn't pass a client. A client the caller passes is used as it is; make it after
    forking, or let the SDK make its own.
    """

    def __init__(self, timeout: float = TIMEOUT) -> None:
        self._timeout = timeout
        self._lock = threading.Lock()
        self._client: httpx.Client | None = None
        _background.reset_after_fork(self)

    def _after_fork(self) -> None:
        self._lock = threading.Lock()
        self._client = None  # the parent's; closing it here would close the parent's sockets

    def current(self) -> httpx.Client:
        found = self._client
        if found is not None:
            return found
        with self._lock:
            if self._client is None:
                self._client = client(self._timeout)
            return self._client

    def get(self, url: str, **options: Any) -> httpx.Response:
        return self.current().get(url, **options)

    def post(self, url: str, **options: Any) -> httpx.Response:
        return self.current().post(url, **options)

    def close(self) -> None:
        with self._lock:
            found, self._client = self._client, None
        if found is not None:
            found.close()


HttpClient = httpx.Client | ProcessClient


def async_client(timeout: float = TIMEOUT) -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=timeout, follow_redirects=False, headers={"user-agent": _user_agent()})


def _user_agent() -> str:
    from . import __version__  # noqa: PLC0415 - the package imports this module

    return f"avrik-core-platform-python/{__version__}"


@dataclass(frozen=True)
class ErrorBody:
    """The console's error shape (src/server/api/errors.ts): ``error``, ``message``, ``problems``, ``retryAfter``."""

    error: str
    message: str
    problems: list[dict[str, Any]]
    retry_after: float | None


def error_body(response: httpx.Response) -> ErrorBody:
    try:
        data = json.loads(response.content[: 1 << 20])
    except ValueError:
        data = None
    if not isinstance(data, dict):
        data = {}
    retry = data.get("retryAfter")
    header = response.headers.get("retry-after")
    retry_after: float | None = None
    if isinstance(retry, int | float):
        retry_after = float(retry)
    elif header is not None:
        try:
            retry_after = float(header)
        except ValueError:
            retry_after = None
    problems = data.get("problems")
    return ErrorBody(
        error=str(data.get("error") or ""),
        message=str(data.get("message") or "")[:500],
        problems=[p for p in problems if isinstance(p, dict)] if isinstance(problems, list) else [],
        retry_after=retry_after,
    )


def redact(secret: str) -> str:
    """A credential as it may appear anywhere: its 12-character prefix, then an ellipsis."""
    return f"{secret[:12]}…" if len(secret) > 12 else "…"
