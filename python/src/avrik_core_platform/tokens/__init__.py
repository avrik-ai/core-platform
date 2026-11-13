"""Exchange a service account key or personal token for a short-lived token (FR-021a, research R10).

    tokens = ServiceTokens(base_url="https://console.example.com", credential=os.environ["INSIGHTS_KEY"])
    token = tokens.get()        # reused until it nears expiry

A token is fetched again once less than the larger of 60 seconds and a fifth of its life remains. Concurrent callers
share one exchange. The credential never appears in logs, errors or ``repr``.
"""

from __future__ import annotations

import asyncio
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import httpx

from .. import _background, _http
from ..errors import ConsoleUnavailable, CredentialRefused, RateLimited

__all__ = ["AsyncServiceTokens", "ServiceTokens"]


@dataclass(frozen=True)
class _Token:
    token: str
    expires_at: float
    refresh_after: float

    def __repr__(self) -> str:
        return f"_Token(expires_at={self.expires_at})"


def _body(app_id: str | None) -> dict[str, str]:
    return {"appId": app_id} if app_id else {}


def _answer(response: httpx.Response, now: float) -> _Token:
    if response.status_code == 200:
        try:
            data: Any = response.json()
            token = data["token"]
            expires = datetime.fromisoformat(str(data["expiresAt"]).replace("Z", "+00:00")).timestamp()
        except (ValueError, KeyError, TypeError):
            raise ConsoleUnavailable("the console's token answer couldn't be read") from None
        if not isinstance(token, str) or not token:
            raise ConsoleUnavailable("the console's token answer had no token")
        life = max(expires - now, 0.0)
        return _Token(token, expires, expires - max(60.0, life / 5))
    body = _http.error_body(response)
    if response.status_code == 429:
        raise RateLimited(body.retry_after)
    if response.status_code >= 500:
        raise ConsoleUnavailable(f"the console answered {response.status_code} to the token exchange")
    raise CredentialRefused(response.status_code, body.error or "refused", body.message)


class ServiceTokens:
    """Short-lived tokens for a key or personal token, for synchronous code."""

    def __init__(
        self, base_url: str, credential: str, app_id: str | None = None, http: httpx.Client | None = None
    ) -> None:
        if not credential:
            raise ValueError("credential is required")
        self._url = f"{_http.base_url(base_url)}{_http.API}/auth/token"
        self._credential = credential
        self._app_id = app_id
        self._http: _http.HttpClient = http or _http.ProcessClient()
        self._lock = threading.Lock()
        self._current: _Token | None = None
        self._now: Callable[[], float] = time.time
        _background.reset_after_fork(self)

    def _after_fork(self) -> None:
        self._lock = threading.Lock()

    def __repr__(self) -> str:
        return f"ServiceTokens(credential={_http.redact(self._credential)!r}, app_id={self._app_id!r})"

    def get(self) -> str:
        """A short-lived token. Raises ``CredentialRefused``, ``RateLimited`` or ``ConsoleUnavailable``."""
        current = self._current
        if current is not None and self._now() < current.refresh_after:
            return current.token
        with self._lock:
            current = self._current
            if current is not None and self._now() < current.refresh_after:
                return current.token
            try:
                response = self._http.post(
                    self._url, json=_body(self._app_id), headers={"authorization": f"Bearer {self._credential}"}
                )
            except httpx.HTTPError as error:
                raise ConsoleUnavailable(f"the console couldn't be reached: {type(error).__name__}") from None
            self._current = _answer(response, self._now())
            return self._current.token

    def __call__(self) -> str:
        return self.get()


class AsyncServiceTokens:
    """Short-lived tokens for a key or personal token, for async code. ``await tokens.get()``."""

    def __init__(
        self, base_url: str, credential: str, app_id: str | None = None, http: httpx.AsyncClient | None = None
    ) -> None:
        if not credential:
            raise ValueError("credential is required")
        self._url = f"{_http.base_url(base_url)}{_http.API}/auth/token"
        self._credential = credential
        self._app_id = app_id
        self._http = http
        self._owns_http = http is None
        self._current: _Token | None = None
        self._inflight: asyncio.Future[_Token] | None = None
        self._now: Callable[[], float] = time.time

    def __repr__(self) -> str:
        return f"AsyncServiceTokens(credential={_http.redact(self._credential)!r}, app_id={self._app_id!r})"

    async def get(self) -> str:
        current = self._current
        if current is not None and self._now() < current.refresh_after:
            return current.token
        if self._inflight is None or self._inflight.done():
            self._inflight = asyncio.ensure_future(self._exchange())
        inflight = self._inflight
        try:
            return (await asyncio.shield(inflight)).token
        finally:
            if inflight.done() and self._inflight is inflight:
                self._inflight = None

    async def __call__(self) -> str:
        return await self.get()

    async def _exchange(self) -> _Token:
        if self._http is None:
            self._http = _http.async_client()
        try:
            response = await self._http.post(
                self._url, json=_body(self._app_id), headers={"authorization": f"Bearer {self._credential}"}
            )
        except httpx.HTTPError as error:
            raise ConsoleUnavailable(f"the console couldn't be reached: {type(error).__name__}") from None
        self._current = _answer(response, self._now())
        return self._current

    async def aclose(self) -> None:
        if self._http is not None and self._owns_http:
            await self._http.aclose()
