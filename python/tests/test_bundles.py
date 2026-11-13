"""Bundle freshness, sharing and many orgs (FR-010, FR-011, SC-008, task T027)."""

from __future__ import annotations

import threading
import time
from datetime import UTC, datetime, timedelta

import pytest

from avrik_core_platform.authz import Authorizer, Resource
from fakes import APP, BASE, CREDENTIAL, ORG, USER, FakeConsole, MemorySink, bundle, claims

RESOURCE = Resource("compliance::Policy", "p1", APP)


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def make(console: FakeConsole, wait: float = 5.0, refresh: float = 30.0) -> tuple[Authorizer, Clock]:
    a = Authorizer(BASE, CREDENTIAL, audit=MemorySink(), http=console.http(), wait=wait, refresh=refresh)
    clock = Clock()
    a._bundles.clock = clock
    return a, clock


def wait_for(condition: object, timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if condition():  # type: ignore[operator]
            return
        time.sleep(0.01)
    raise AssertionError("timed out")


def test_first_use_fetches_then_revalidates_with_the_etag() -> None:
    console = FakeConsole()
    a, clock = make(console)
    assert a.check(claims(), "compliance:policy:read", RESOURCE).allowed
    assert len(console.bundle_requests) == 1
    assert "if-none-match" not in console.bundle_requests[0].headers
    clock.now += 31
    assert a.check(claims(), "compliance:policy:read", RESOURCE).allowed  # due: decided at once, refreshed behind
    wait_for(lambda: len(console.bundle_requests) == 2)
    assert console.bundle_requests[1].headers["if-none-match"] == '"1"'
    a.close()


def test_a_due_bundle_is_used_while_it_refreshes() -> None:
    console = FakeConsole()
    a, clock = make(console)
    a.check(claims(), "compliance:policy:read", RESOURCE)
    console.delay = 1.0
    clock.now += 45
    start = time.perf_counter()
    assert a.check(claims(), "compliance:policy:read", RESOURCE).allowed
    assert time.perf_counter() - start < 0.1
    a.close()


def test_a_stale_bundle_waits_then_denies() -> None:
    console = FakeConsole()
    a, clock = make(console, wait=0.3)
    a.check(claims(), "compliance:policy:read", RESOURCE)
    console.down = True
    clock.now += 61
    decision = a.check(claims(), "compliance:policy:read", RESOURCE)
    assert not decision.allowed
    assert decision.error is not None
    assert "more than 60 s old" in decision.error
    console.down = False
    console.delay = 2.0
    clock.now += 61
    start = time.perf_counter()
    decision = a.check(claims(), "compliance:policy:read", RESOURCE)
    assert not decision.allowed
    assert decision.error is not None
    assert "within 0.3 s" in decision.error
    assert time.perf_counter() - start < 1.0
    a.close()


def test_no_bundle_and_a_console_down() -> None:
    console = FakeConsole()
    console.down = True
    a, _ = make(console)
    decision = a.check(claims(), "compliance:policy:read", RESOURCE)
    assert not decision.allowed
    assert decision.error == f"no bundle for org {ORG} yet"
    a.close()


def test_concurrent_checks_share_one_fetch() -> None:
    console = FakeConsole()
    console.delay = 0.2
    a, _ = make(console)
    results: list[bool] = []
    threads = [
        threading.Thread(target=lambda: results.append(a.check(claims(), "compliance:policy:read", RESOURCE).allowed))
        for _ in range(100)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert results == [True] * 100
    assert len(console.bundle_requests) == 1
    a.close()


def test_background_refreshes_are_bounded() -> None:
    console = FakeConsole()
    orgs = [f"0199d6a2-7a43-7c11-8f6e-{index:012d}" for index in range(50)]
    for org in orgs:
        console.set_bundle(bundle(org=org))
    a = Authorizer(BASE, CREDENTIAL, audit=MemorySink(), http=console.http(), refresh=0.2)
    for org in orgs:
        a.check(claims(org=org), "compliance:policy:read", RESOURCE)
    console.delay = 0.2
    with console.lock:
        console.max_inflight = 0
    time.sleep(1.5)
    assert 1 <= console.max_inflight <= 8
    a.close()


def test_idle_orgs_are_dropped() -> None:
    console = FakeConsole()
    a = Authorizer(BASE, CREDENTIAL, audit=MemorySink(), http=console.http(), refresh=0.1)
    clock = Clock()
    a._bundles.clock = clock
    a.check(claims(), "compliance:policy:read", RESOURCE)
    clock.now += 3601
    wait_for(lambda: ORG not in a._bundles._orgs)
    a.close()


def test_a_licensing_change_fetches_whole() -> None:
    console = FakeConsole()
    due = (datetime.now(UTC) - timedelta(seconds=1)).isoformat().replace("+00:00", "Z")
    console.set_bundle(bundle(licensingRefreshAt=due))
    a, clock = make(console)
    a.check(claims(), "compliance:policy:read", RESOURCE)
    clock.now += 31
    a.check(claims(), "compliance:policy:read", RESOURCE)
    wait_for(lambda: len(console.bundle_requests) == 2)
    assert "if-none-match" not in console.bundle_requests[1].headers
    a.close()


def test_an_org_the_console_doesnt_have() -> None:
    console = FakeConsole()
    a, _ = make(console)
    other = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e77"
    decision = a.check(claims(org=other), "compliance:policy:read", RESOURCE)
    assert not decision.allowed
    assert decision.error == f"org {other} doesn't exist"
    a.close()


def test_settings_are_bounded() -> None:
    for options in ({"refresh": 61.0}, {"max_stale": 61.0}, {"refresh": 0.0}, {"wait": -1.0}):
        with pytest.raises(ValueError):
            Authorizer(BASE, CREDENTIAL, audit=MemorySink(), **options)  # pyright: ignore[reportArgumentType]
    with pytest.raises(ValueError, match="backend credential"):
        Authorizer(BASE, "acp_not_a_backend_key", audit=MemorySink())


def test_a_permission_change_applies_within_one_refresh() -> None:
    console = FakeConsole()
    a, clock = make(console)
    assert a.check(claims(), "compliance:policy:read", RESOURCE).allowed
    console.set_bundle(bundle(version="2", assignments=[]))
    clock.now += 31
    a.check(claims(), "compliance:policy:read", RESOURCE)  # starts the refresh
    wait_for(lambda: not a.check(claims(), "compliance:policy:read", RESOURCE).allowed)
    assert not a.check(claims(USER), "compliance:policy:read", RESOURCE).allowed
    a.close()


async def test_async_checks_wait_without_blocking() -> None:
    import asyncio

    console = FakeConsole()
    console.delay = 0.3
    a, _ = make(console)
    ticks = 0

    async def tick() -> None:
        nonlocal ticks
        for _ in range(20):
            ticks += 1
            await asyncio.sleep(0.01)

    decision, _ = await asyncio.gather(a.check_async(claims(), "compliance:policy:read", RESOURCE), tick())
    assert decision.allowed
    assert ticks == 20
    await a.aclose()
