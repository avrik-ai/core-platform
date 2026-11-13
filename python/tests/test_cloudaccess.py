"""Cloud access (FR-022, FR-023, task T047)."""

from __future__ import annotations

import asyncio
import json
import threading
import time
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest

from avrik_core_platform.cloudaccess import (
    ApiError,
    AsyncCloudAccess,
    CloudAccess,
    NotFound,
    TemporaryAccess,
    Unavailable,
)
from avrik_core_platform.errors import ConsoleUnavailable

BASE = "https://console.example.com"
ACCOUNT = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e30"
APP = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e02"
SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
SESSION = "FwoGZXIvYXdzEXAMPLESESSIONTOKEN"


class Console:
    def __init__(self, life: float = 900.0) -> None:
        self.life = life
        self.requests: list[httpx.Request] = []
        self.status = 200
        self.body: dict[str, Any] = {}
        self.delay = 0.0
        self.now = time.time()
        self.lock = threading.Lock()

    def answer(self, request: httpx.Request) -> httpx.Response:
        with self.lock:
            self.requests.append(request)
        if self.status != 200:
            return httpx.Response(self.status, json=self.body or {"error": "not_found", "message": "Not found."})
        expires = datetime.fromtimestamp(self.now + self.life, UTC).isoformat().replace("+00:00", "Z")
        return httpx.Response(
            200,
            json={
                "provider": "aws",
                "accountId": ACCOUNT,
                "providerAccountId": "123456789012",
                "regions": ["us-east-1"],
                "expiresAt": expires,
                "aws": {"accessKeyId": "ASIAEXAMPLE", "secretAccessKey": SECRET, "sessionToken": SESSION},
            },
        )

    def handler(self, request: httpx.Request) -> httpx.Response:
        if self.delay:
            time.sleep(self.delay)
        return self.answer(request)

    async def async_handler(self, request: httpx.Request) -> httpx.Response:
        if self.delay:
            await asyncio.sleep(self.delay)
        return self.answer(request)

    def client(self, token: Any = "caller-token") -> CloudAccess:
        cloud = CloudAccess(BASE, token, http=httpx.Client(transport=httpx.MockTransport(self.handler)))
        cloud._cache.now = lambda: self.now
        return cloud

    def async_client(self, token: Any = "caller-token") -> AsyncCloudAccess:
        cloud = AsyncCloudAccess(BASE, token, http=httpx.AsyncClient(transport=httpx.MockTransport(self.async_handler)))
        cloud._cache.now = lambda: self.now
        return cloud


def test_the_request() -> None:
    console = Console()
    access = console.client().access(ACCOUNT, APP, "cloudops:account:deploy", ["us-east-1"], 1800)
    [request] = console.requests
    assert request.url.path == f"/api/core-platform/v1/cloud/accounts/{ACCOUNT}/access"
    assert request.url.params["app"] == APP
    assert request.headers["authorization"] == "Bearer caller-token"
    assert json.loads(request.content) == {
        "action": "cloudops:account:deploy",
        "appId": APP,
        "regions": ["us-east-1"],
        "durationSeconds": 1800,
    }
    assert isinstance(access, TemporaryAccess)
    assert (access.access_key_id, access.secret_access_key, access.session_token) == ("ASIAEXAMPLE", SECRET, SESSION)
    assert access.regions == ("us-east-1",)
    console.client().access(ACCOUNT, APP, "cloudops:account:deploy")
    assert json.loads(console.requests[1].content) == {"action": "cloudops:account:deploy", "appId": APP}


def test_reused_while_more_than_five_minutes_remain() -> None:
    console = Console(life=900)
    cloud = console.client()
    first = cloud.access(ACCOUNT, APP, "cloudops:account:deploy")
    console.now += 599
    assert cloud.access(ACCOUNT, APP, "cloudops:account:deploy") is first
    console.now += 2
    assert cloud.access(ACCOUNT, APP, "cloudops:account:deploy") is not first
    assert len(console.requests) == 2


def test_the_cache_key() -> None:
    console = Console()
    cloud = console.client()
    cloud.access(ACCOUNT, APP, "a:b:c")
    for change in (
        {"action": "a:b:d"},
        {"regions": ["eu-west-1"]},
        {"duration_seconds": 3600},
        {"app_id": "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e99"},
    ):
        arguments: dict[str, Any] = {"account_id": ACCOUNT, "app_id": APP, "action": "a:b:c", **change}
        cloud.access(**arguments)
    other_caller = console.client("other-token")
    other_caller._cache = cloud._cache
    other_caller.access(ACCOUNT, APP, "a:b:c")
    assert len(console.requests) == 6
    assert all("caller-token" not in key and "other-token" not in key for key in cloud._cache.entries)


def test_expired_entries_are_swept() -> None:
    console = Console(life=900)
    cloud = console.client()
    cloud.access(ACCOUNT, APP, "a:b:c")
    console.now += 901
    cloud.access(ACCOUNT, APP, "a:b:other")
    assert len(cloud._cache.entries) == 1


@pytest.mark.parametrize(
    ("status", "kind"), [(404, NotFound), (409, Unavailable), (503, Unavailable), (401, ApiError), (429, ApiError)]
)
def test_answers(status: int, kind: type[ApiError]) -> None:
    console = Console()
    console.status = status
    console.body = {"error": "rate_limited" if status == 429 else "x", "message": "m", "retryAfter": 7}
    with pytest.raises(kind) as error:
        console.client().access(ACCOUNT, APP, "a:b:c")
    assert error.value.status == status
    if status == 429:
        assert error.value.retry_after == 7
        assert type(error.value) is ApiError


def test_unreachable() -> None:
    def fail(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    with pytest.raises(ConsoleUnavailable):
        CloudAccess(BASE, "t", http=httpx.Client(transport=httpx.MockTransport(fail))).access(ACCOUNT, APP, "a:b:c")


def test_the_token_may_be_a_callable() -> None:
    console = Console()
    calls = 0

    def token() -> str:
        nonlocal calls
        calls += 1
        return "from-callable"

    console.client(token).access(ACCOUNT, APP, "a:b:c")
    assert calls == 1
    assert console.requests[0].headers["authorization"] == "Bearer from-callable"


def test_secrets_stay_out_of_repr() -> None:
    access = Console().client().access(ACCOUNT, APP, "a:b:c")
    assert SECRET not in repr(access)
    assert SESSION not in repr(access)
    assert "caller-token" not in repr(Console().client())


def test_concurrent_calls_share_one_request() -> None:
    console = Console()
    console.delay = 0.1
    cloud = console.client()
    threads = [threading.Thread(target=lambda: cloud.access(ACCOUNT, APP, "a:b:c")) for _ in range(20)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(console.requests) == 1


async def test_async_equals_sync() -> None:
    console = Console()
    console.delay = 0.05

    async def token() -> str:
        return "async-token"

    cloud = console.async_client(token)
    results = await asyncio.gather(*(cloud.access(ACCOUNT, APP, "a:b:c") for _ in range(20)))
    assert len(console.requests) == 1
    assert results[0] == console.client().access(ACCOUNT, APP, "a:b:c")
    assert console.requests[0].headers["authorization"] == "Bearer async-token"
    console.status = 404
    with pytest.raises(NotFound):
        await console.async_client().access(ACCOUNT, APP, "a:b:other")
    assert SECRET not in repr(results[0])
    await cloud.aclose()
