"""The Authorizer's answers, records and sinks (FR-012, FR-013, FR-021, SC-003, task T028)."""

from __future__ import annotations

import asyncio
import time

import pytest

from avrik_core_platform.authz import Authorizer, Resource
from avrik_core_platform.errors import NotAllowed
from fakes import APP, BASE, CREDENTIAL, ORG, POLICY, ROLE, SET, USER, FakeConsole, MemorySink, bundle, claims

RESOURCE = Resource("compliance::Policy", "p1", APP)


def make(
    console: FakeConsole | None = None, sink: MemorySink | None = None
) -> tuple[Authorizer, FakeConsole, MemorySink]:
    console = console or FakeConsole()
    sink = sink or MemorySink()
    return Authorizer(BASE, CREDENTIAL, audit=sink, http=console.http()), console, sink


def test_reasons_name_the_role_set_and_rule() -> None:
    a, _, _ = make()
    decision = a.check(claims(), "compliance:policy:update", RESOURCE)
    assert decision.allowed
    assert decision.policies == (POLICY,)
    assert [(r.kind, r.role, r.permission_set, r.rule) for r in decision.reasons] == [
        ("rule", "Compliance editor", "Policy editors", "r1")
    ]
    a.close()


def test_the_record_of_a_check() -> None:
    a, _, sink = make()
    a.check(claims(), "compliance:policy:update", RESOURCE)
    [record] = sink.records
    assert (record.org_id, record.app_id, record.principal_type, record.principal_id) == (ORG, APP, "user", USER)
    assert (record.action, record.resource_type, record.resource_id) == (
        "compliance:policy:update",
        "compliance::Policy",
        "p1",
    )
    assert record.allowed
    assert record.policies == (POLICY,)
    assert record.error == ""
    assert record.problem() == ""
    a.close()


def test_require_raises_not_allowed_with_the_decision() -> None:
    a, _, _ = make()
    a.require(claims(), "compliance:policy:read", RESOURCE)
    with pytest.raises(NotAllowed) as error:
        a.require(claims("0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e99"), "compliance:policy:read", RESOURCE)
    assert error.value.decision.allowed is False
    a.close()


def test_filter_records_one_batch_per_type_per_200() -> None:
    console = FakeConsole()
    rule_policy = (
        f'permit (principal in platform::PermissionSet::"{SET}", '
        'action == platform::Action::"compliance:policy:read", resource);'
    )
    actions = bundle()["actions"]
    actions[0]["appliesTo"] = ["compliance::Policy", "compliance::Rule"]
    console.set_bundle(bundle(policies={POLICY: rule_policy}, actions=actions))
    a, _, sink = make(console)
    resources = [
        Resource("compliance::Policy" if index % 2 else "compliance::Rule", f"r{index}", APP if index % 3 else None)
        for index in range(450)
    ]
    allowed = a.filter(claims(), "compliance:policy:read", resources)
    assert len(allowed) == 450
    assert allowed == [not (index % 2 and index % 3 == 0) for index in range(450)]  # policies need an App
    assert len(sink.records) == 6
    assert [len(r.items) for r in sink.records] == [100, 100, 100, 100, 25, 25]
    assert all(r.problem() == "" for r in sink.records)
    assert {r.resource_type for r in sink.records} == {"compliance::Policy", "compliance::Rule"}
    for record in sink.records:
        assert record.allowed == all(item.allowed for item in record.items)
    refused = next(i for r in sink.records for i in r.items if not i.allowed)
    assert refused.error == "app-required"
    a.close()


async def test_async_twins_equal_sync() -> None:
    a, _, _ = make()
    other = claims("0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e99")
    for caller in (claims(), other):
        assert await a.check_async(caller, "compliance:policy:read", RESOURCE) == a.check(
            caller, "compliance:policy:read", RESOURCE
        )
    resources = [Resource("compliance::Policy", f"p{i}", APP) for i in range(10)]
    assert await a.filter_async(claims(), "compliance:policy:read", resources) == a.filter(
        claims(), "compliance:policy:read", resources
    )
    await a.require_async(claims(), "compliance:policy:read", RESOURCE)
    with pytest.raises(NotAllowed):
        await a.require_async(other, "compliance:policy:read", RESOURCE)
    await a.aclose()


async def test_license_keys_come_from_the_bundle() -> None:
    console = FakeConsole()
    console.set_bundle(bundle(licenseKeys=["key-1", "key-2"]))
    a, _, _ = make(console)
    assert a.license_keys(ORG) == ["key-1", "key-2"]
    assert await a.license_keys_async(ORG) == ["key-1", "key-2"]
    with pytest.raises(LookupError):
        a.license_keys("0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e77")
    a.close()


def test_a_slow_console_doesnt_slow_checks() -> None:
    """SC-003: with every answer delayed 3 s, checks on a due bundle each take under 100 ms."""
    a, console, _ = make()
    a.check(claims(), "compliance:policy:read", RESOURCE)
    clock_start = a._bundles.clock()
    a._bundles.clock = lambda: clock_start + 45  # due for refresh, still within max_stale
    console.delay = 3.0
    for _ in range(20):
        start = time.perf_counter()
        assert a.check(claims(), "compliance:policy:read", RESOURCE).allowed
        assert time.perf_counter() - start < 0.1
    a._bundles.close()


def test_a_custom_sink_gets_every_record_and_its_failure_denies() -> None:
    a, _, sink = make()
    a.check(claims(), "compliance:policy:read", RESOURCE)
    a.filter(claims(), "compliance:policy:read", [RESOURCE, RESOURCE])
    assert len(sink.records) == 2
    sink.fail = OSError("disk full")
    decision = a.check(claims(), "compliance:policy:read", RESOURCE)
    assert not decision.allowed
    assert decision.error == "the decision couldn't be recorded: disk full"
    assert a.filter(claims(), "compliance:policy:read", [RESOURCE]) == [False]
    a.close()
    assert sink.closed


def test_a_record_the_console_would_refuse_denies() -> None:
    a, _, sink = make()
    decision = a.check(claims(), "compliance:policy:read", Resource("compliance::Policy", "p" * 201, APP))
    assert not decision.allowed
    assert decision.error is not None
    assert "resource id must be 1 to 200 characters" in decision.error
    assert sink.records == []
    a.close()


def test_no_verified_caller() -> None:
    a, _, _ = make()
    decision = a.check(None, "compliance:policy:read", RESOURCE)  # pyright: ignore[reportArgumentType]
    assert decision.error == "no verified caller"
    a.close()


def test_secrets_stay_out_of_repr() -> None:
    a, _, _ = make()
    assert CREDENTIAL not in repr(a)
    a.close()


def test_role_held_through_a_team() -> None:
    console = FakeConsole()
    team = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e20"
    console.set_bundle(bundle(teams={team: [USER]}, assignments=[{"id": "a", "role": ROLE, "team": team, "app": APP}]))
    a, _, _ = make(console)
    decision = a.check(claims(), "compliance:policy:read", RESOURCE)
    assert decision.allowed
    assert decision.reasons[0].role == "Compliance editor"
    a.close()


async def test_many_concurrent_async_checks() -> None:
    a, _, sink = make()
    decisions = await asyncio.gather(*(a.check_async(claims(), "compliance:policy:read", RESOURCE) for _ in range(200)))
    assert all(d.allowed for d in decisions)
    assert len(sink.records) == 200
    await a.aclose()


def test_the_org_is_in_no_app_and_an_app_is_in_itself_whatever_was_passed() -> None:
    """As the console places them: a caller's App on the org would let roles assigned in that App decide for the org."""
    from types import SimpleNamespace
    from typing import Any

    from avrik_core_platform.authz import _resource_in

    snapshot: Any = SimpleNamespace(org=ORG)
    org = _resource_in(snapshot, Resource("platform::Org", "anything", APP))
    assert (org.id, org.app_id) == (ORG, None)
    for given in (None, "another-app"):
        assert _resource_in(snapshot, Resource("platform::App", APP, given)).app_id == APP
    assert _resource_in(snapshot, Resource("compliance::Policy", "p1", APP)).app_id == APP
