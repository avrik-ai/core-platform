"""The token exchange (FR-021a, task T020)."""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest

from avrik_core_platform.errors import ConsoleUnavailable, CredentialRefused, RateLimited
from avrik_core_platform.tokens import AsyncServiceTokens, ServiceTokens

BASE = "https://console.example.com"
KEY = "acp_abcd1234_0123456789abcdef0123456789abcdef"
APP = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e02"


class Console:
    def __init__(self, life: float = 900.0) -> None:
        self.life = life
        self.requests: list[httpx.Request] = []
        self.status = 200
        self.body: dict[str, Any] | None = None
        self.delay = 0.0
        self.fail: Exception | None = None
        self.lock = threading.Lock()
        self.now = time.time()

    def answer(self, request: httpx.Request) -> httpx.Response:
        with self.lock:
            self.requests.append(request)
            count = len(self.requests)
        if self.fail is not None:
            raise self.fail
        if self.status != 200:
            return httpx.Response(self.status, json=self.body or {"error": "unauthenticated", "message": "no"})
        expires = datetime.fromtimestamp(self.now + self.life, UTC).isoformat().replace("+00:00", "Z")
        return httpx.Response(200, json={"token": f"token-{count}", "expiresAt": expires})

    def handler(self, request: httpx.Request) -> httpx.Response:
        if self.delay:
            time.sleep(self.delay)
        return self.answer(request)

    async def async_handler(self, request: httpx.Request) -> httpx.Response:
        if self.delay:
            await asyncio.sleep(self.delay)
        return self.answer(request)

    def tokens(self, app_id: str | None = None) -> ServiceTokens:
        tokens = ServiceTokens(BASE, KEY, app_id, http=httpx.Client(transport=httpx.MockTransport(self.handler)))
        tokens._now = lambda: self.now
        return tokens

    def async_tokens(self, app_id: str | None = None) -> AsyncServiceTokens:
        transport = httpx.MockTransport(self.async_handler)
        tokens = AsyncServiceTokens(BASE, KEY, app_id, http=httpx.AsyncClient(transport=transport))
        tokens._now = lambda: self.now
        return tokens


def test_reuses_then_refreshes_before_expiry() -> None:
    console = Console(life=900)
    tokens = console.tokens()
    assert tokens.get() == "token-1"
    console.now += 900 - 181  # more than a fifth of 900 s (180 s) remains
    assert tokens.get() == "token-1"
    console.now += 2
    assert tokens.get() == "token-2"


def test_short_lives_refresh_a_minute_early() -> None:
    console = Console(life=120)
    tokens = console.tokens()
    tokens.get()
    console.now += 59
    assert tokens.get() == "token-1"
    console.now += 2
    assert tokens.get() == "token-2"


def test_the_request() -> None:
    console = Console()
    console.tokens(APP).get()
    request = console.requests[0]
    assert request.method == "POST"
    assert str(request.url) == f"{BASE}/api/core-platform/v1/auth/token"
    assert request.headers["authorization"] == f"Bearer {KEY}"
    assert json.loads(request.content) == {"appId": APP}
    console.tokens().get()
    assert json.loads(console.requests[1].content) == {}


def test_concurrent_callers_share_one_exchange() -> None:
    console = Console()
    console.delay = 0.1
    tokens = console.tokens()
    results: list[str] = []
    threads = [threading.Thread(target=lambda: results.append(tokens.get())) for _ in range(50)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert results == ["token-1"] * 50
    assert len(console.requests) == 1


@pytest.mark.parametrize("status", [401, 403, 404, 422])
def test_refusals(status: int) -> None:
    console = Console()
    console.status = status
    with pytest.raises(CredentialRefused) as error:
        console.tokens().get()
    assert error.value.status == status


def test_rate_limited_and_unavailable() -> None:
    console = Console()
    console.status = 429
    console.body = {"error": "rate_limited", "message": "slow down", "retryAfter": 12}
    with pytest.raises(RateLimited) as limited:
        console.tokens().get()
    assert limited.value.retry_after == 12
    console.status = 503
    with pytest.raises(ConsoleUnavailable):
        console.tokens().get()
    console.status = 200
    console.fail = httpx.ConnectError("refused")
    with pytest.raises(ConsoleUnavailable):
        console.tokens().get()


def test_the_key_appears_nowhere(caplog: pytest.LogCaptureFixture) -> None:
    console = Console()
    tokens = console.tokens()
    assert KEY not in repr(tokens)
    assert "acp_abcd1234" in repr(tokens)
    with caplog.at_level(logging.DEBUG):
        for status in (401, 429, 503):
            console.status = status
            with pytest.raises(Exception) as error:
                console.tokens().get()
            assert KEY not in str(error.value)
            assert KEY not in repr(error.value)
        console.status = 200
        console.fail = httpx.ConnectError(f"refused {KEY}")
        with pytest.raises(ConsoleUnavailable) as unreachable:
            console.tokens().get()
        assert KEY not in str(unreachable.value)
        assert unreachable.value.__cause__ is None
    assert KEY not in caplog.text


async def test_async_tokens_equal_sync() -> None:
    console = Console(life=900)
    console.delay = 0.05
    tokens = console.async_tokens(APP)
    results = await asyncio.gather(*(tokens.get() for _ in range(50)))
    assert results == ["token-1"] * 50
    assert len(console.requests) == 1
    assert json.loads(console.requests[0].content) == {"appId": APP}
    console.now += 800
    assert await tokens.get() == "token-2"
    assert KEY not in repr(tokens)


async def test_async_errors() -> None:
    console = Console()
    console.status = 404
    with pytest.raises(CredentialRefused):
        await console.async_tokens().get()
    console.status = 429
    console.body = {"error": "rate_limited", "message": "", "retryAfter": 3}
    with pytest.raises(RateLimited):
        await console.async_tokens().get()
