"""Short-lived credentials for a connected cloud account (FR-022, FR-023, research R11), ported from go/cloudaccess.

    cloud = CloudAccess(base_url="https://console.example.com", token=tokens.get)   # a str, or a callable returning one
    access = cloud.access(account_id=acct, app_id=app, action="cloudops:account:deploy")

The console checks the caller's permission and the account's availability on every request not served from memory.
Answers are reused while more than 5 minutes remain, and never written to disk or logs.
"""

from __future__ import annotations

import asyncio
import hashlib
import threading
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any
from urllib.parse import quote

import httpx

from .. import _background, _http
from ..errors import ConsoleUnavailable, CorePlatformError

__all__ = ["ApiError", "AsyncCloudAccess", "CloudAccess", "NotFound", "TemporaryAccess", "Unavailable"]

REUSE_MARGIN = 300.0


class ApiError(CorePlatformError):
    """A refusal in the platform's error shape, such as ``unauthenticated`` for a revoked key, or ``rate_limited``."""

    def __init__(self, status: int, code: str = "", message: str = "", retry_after: float | None = None) -> None:
        text = f"the console answered {status}" + (f" {code}: {message}" if code else "")
        super().__init__(f"cloudaccess: {text}")
        self.status = status
        self.code = code
        self.message = message
        self.retry_after = retry_after


class NotFound(ApiError):
    """Not permitted, or no such account in the App: the platform doesn't say which (404)."""


class Unavailable(ApiError):
    """The account is disconnected, failing, or its provider can't be reached (409, 503)."""


@dataclass(frozen=True)
class TemporaryAccess:
    """Short-lived access to one AWS account. Never store or log it; ``repr`` hides the secrets."""

    account_id: str
    provider_account_id: str
    regions: tuple[str, ...] | None
    expires_at: datetime
    access_key_id: str
    secret_access_key: str = field(repr=False)
    session_token: str = field(repr=False)


def _key(
    token: str, account_id: str, app_id: str, action: str, regions: Sequence[str] | None, duration: int | None
) -> str:
    """Keeps access apart per caller (by a hash of the token, never the token), account, App, action, regions and
    duration."""
    digest = hashlib.sha256(token.encode()).hexdigest()[:16]
    return "|".join([digest, account_id, app_id, action, ",".join(regions or ()), str(duration or "")])


def _request(
    base: str, account_id: str, app_id: str, action: str, regions: Sequence[str] | None, duration: int | None
) -> tuple[str, dict[str, Any]]:
    payload: dict[str, Any] = {"action": action, "appId": app_id}
    if regions:
        payload["regions"] = list(regions)
    if duration:
        payload["durationSeconds"] = duration
    url = f"{base}{_http.API}/cloud/accounts/{quote(account_id, safe='')}/access?app={quote(app_id, safe='')}"
    return url, payload


def _answer(response: httpx.Response) -> TemporaryAccess:
    if response.status_code != 200:
        body = _http.error_body(response)
        if response.status_code == 404:
            raise NotFound(404, body.error, body.message, body.retry_after)
        if response.status_code in (409, 503):
            raise Unavailable(response.status_code, body.error, body.message, body.retry_after)
        raise ApiError(response.status_code, body.error, body.message, body.retry_after)
    try:
        data: Any = response.json()
        aws = data["aws"]
        regions = data.get("regions")
        return TemporaryAccess(
            account_id=str(data["accountId"]),
            provider_account_id=str(data["providerAccountId"]),
            regions=tuple(regions) if isinstance(regions, list) else None,
            expires_at=datetime.fromisoformat(str(data["expiresAt"]).replace("Z", "+00:00")),
            access_key_id=str(aws["accessKeyId"]),
            secret_access_key=str(aws["secretAccessKey"]),
            session_token=str(aws["sessionToken"]),
        )
    except (ValueError, KeyError, TypeError):
        raise ConsoleUnavailable("the console's cloud access answer couldn't be read") from None


class _Cache:
    def __init__(self) -> None:
        self.entries: dict[str, TemporaryAccess] = {}
        self.now: Callable[[], float] = time.time

    def get(self, key: str) -> TemporaryAccess | None:
        now = self.now()
        for stale in [k for k, v in self.entries.items() if v.expires_at.timestamp() <= now]:
            del self.entries[stale]  # expired access is dropped from memory
        found = self.entries.get(key)
        if found is not None and found.expires_at.timestamp() - now > REUSE_MARGIN:
            return found
        return None


class CloudAccess:
    """Cloud access for synchronous code."""

    def __init__(self, base_url: str, token: str | Callable[[], str], http: httpx.Client | None = None) -> None:
        self._base = _http.base_url(base_url)
        self._token = token
        self._http: _http.HttpClient = http or _http.ProcessClient()
        self._lock = threading.Lock()
        self._fetching: dict[str, threading.Lock] = {}
        self._cache = _Cache()
        _background.reset_after_fork(self)

    def _after_fork(self) -> None:
        self._lock = threading.Lock()
        self._fetching = {}

    def __repr__(self) -> str:
        return f"CloudAccess(base_url={self._base!r})"

    def access(
        self,
        account_id: str,
        app_id: str,
        action: str,
        regions: Sequence[str] | None = None,
        duration_seconds: int | None = None,
    ) -> TemporaryAccess:
        """Raises ``NotFound``, ``Unavailable``, ``ApiError``, or ``ConsoleUnavailable`` when it can't be reached."""
        token = self._token() if callable(self._token) else self._token
        key = _key(token, account_id, app_id, action, regions, duration_seconds)
        with self._lock:
            cached = self._cache.get(key)
            if cached is not None:
                return cached
            fetching = self._fetching.setdefault(key, threading.Lock())
        # Concurrent calls for the same key share one request; other keys don't wait for it.
        with fetching:
            with self._lock:
                cached = self._cache.get(key)
                if cached is not None:
                    return cached
            url, payload = _request(self._base, account_id, app_id, action, regions, duration_seconds)
            try:
                response = self._http.post(url, json=payload, headers={"authorization": f"Bearer {token}"})
            except httpx.HTTPError as error:
                raise ConsoleUnavailable(f"the console couldn't be reached: {type(error).__name__}") from None
            access = _answer(response)
            with self._lock:
                self._cache.entries[key] = access
                self._fetching.pop(key, None)
            return access


class AsyncCloudAccess:
    """Cloud access for async code. ``token`` may be a string, or a sync or async callable returning one."""

    def __init__(
        self,
        base_url: str,
        token: str | Callable[[], str] | Callable[[], Awaitable[str]],
        http: httpx.AsyncClient | None = None,
    ) -> None:
        self._base = _http.base_url(base_url)
        self._token = token
        self._http = http
        self._owns_http = http is None
        self._cache = _Cache()
        self._inflight: dict[str, asyncio.Future[TemporaryAccess]] = {}

    def __repr__(self) -> str:
        return f"AsyncCloudAccess(base_url={self._base!r})"

    async def _current_token(self) -> str:
        if not callable(self._token):
            return self._token
        value = self._token()
        if isinstance(value, Awaitable):
            return await value
        return value

    async def access(
        self,
        account_id: str,
        app_id: str,
        action: str,
        regions: Sequence[str] | None = None,
        duration_seconds: int | None = None,
    ) -> TemporaryAccess:
        token = await self._current_token()
        key = _key(token, account_id, app_id, action, regions, duration_seconds)
        cached = self._cache.get(key)
        if cached is not None:
            return cached
        pending = self._inflight.get(key)
        if pending is None:
            pending = asyncio.ensure_future(
                self._fetch(key, token, account_id, app_id, action, regions, duration_seconds)
            )
            self._inflight[key] = pending
        try:
            return await asyncio.shield(pending)
        finally:
            if pending.done():
                self._inflight.pop(key, None)

    async def _fetch(
        self,
        key: str,
        token: str,
        account_id: str,
        app_id: str,
        action: str,
        regions: Sequence[str] | None,
        duration: int | None,
    ) -> TemporaryAccess:
        if self._http is None:
            self._http = _http.async_client()
        url, payload = _request(self._base, account_id, app_id, action, regions, duration)
        try:
            response = await self._http.post(url, json=payload, headers={"authorization": f"Bearer {token}"})
        except httpx.HTTPError as error:
            raise ConsoleUnavailable(f"the console couldn't be reached: {type(error).__name__}") from None
        access = _answer(response)
        self._cache.entries[key] = access
        return access

    async def aclose(self) -> None:
        if self._http is not None and self._owns_http:
            await self._http.aclose()
