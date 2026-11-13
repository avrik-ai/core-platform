"""SC-002: in an org with 500 roles, 2,000 rules and 10,000 assignments, a check under 10 ms and a 100-item filter
under 50 ms at the 95th percentile (task T029). Run alone in CI: ``pytest -m performance``."""

from __future__ import annotations

import time
import uuid
from typing import Any

import httpx
import pytest

from avrik_core_platform.authz import Authorizer, Resource
from fakes import BASE, CREDENTIAL, MemorySink, claims

pytestmark = pytest.mark.performance

ORG = str(uuid.uuid5(uuid.NAMESPACE_URL, "perf-org"))
APP = str(uuid.uuid5(uuid.NAMESPACE_URL, "perf-app"))


def ident(*parts: object) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "/".join(map(str, parts))))


def large_bundle(subject: str) -> dict[str, Any]:
    policies: dict[str, str] = {}
    permission_sets: dict[str, list[str]] = {}
    roles: dict[str, list[str]] = {}
    for index in range(500):
        role, permission_set = ident("role", index), ident("set", index)
        members = f'principal in platform::PermissionSet::"{permission_set}"'
        texts = [
            f'permit ({members}, action == platform::Action::"demo:project:read", resource is demo::Project);',
            f'permit ({members}, action == platform::Action::"demo:project:update", resource is demo::Project) '
            'when { resource has environment && resource.environment == "sandbox" };',
            f'permit ({members}, action == platform::Action::"demo:document:read", resource is demo::Document);',
            f'forbid ({members}, action == platform::Action::"demo:project:delete", resource is demo::Project) '
            'when { resource.hasTag("locked") && resource.getTag("locked") == "yes" };',
        ]
        ids = [ident("policy", index, n) for n in range(4)]
        policies.update(zip(ids, texts, strict=True))
        permission_sets[permission_set] = ids
        roles[role] = [permission_set]
    assignments: list[dict[str, Any]] = []
    for index in range(10_000):
        user = subject if index < 5 else ident("user", index % 2000)
        assignments.append({"id": ident("a", index), "role": ident("role", index % 500), "user": user, "app": None})
    return {
        "format": 1,
        "org": ORG,
        "version": "perf",
        "policies": policies,
        "system": [],
        "guardrails": [],
        "permissionSets": permission_sets,
        "roles": roles,
        "assignments": assignments,
        "teams": {},
        "apps": [APP],
        "appModules": {APP: ["demo"]},
        "disabled": {"users": [], "apps": [], "teams": [], "serviceAccounts": []},
        "actions": [
            {"id": "demo:project:read", "parents": [], "appliesTo": ["demo::Project"]},
            {"id": "demo:project:update", "parents": [], "appliesTo": ["demo::Project"]},
        ],
        "resourceTypes": {"demo::Project": "app"},
        "labels": {"policies": {}, "roles": {}, "permissionSets": {}, "teams": {}, "apps": {}},
    }


def p95(samples: list[float]) -> float:
    return sorted(samples)[int(len(samples) * 0.95)]


def test_check_and_filter_latency() -> None:
    subject = ident("subject")
    body = large_bundle(subject)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=body, headers={"etag": '"perf"'})

    caller = claims(subject, ORG)
    with Authorizer(
        BASE, CREDENTIAL, audit=MemorySink(), http=httpx.Client(transport=httpx.MockTransport(handler))
    ) as a:
        resource = Resource("demo::Project", "p1", APP, {"environment": "sandbox"})
        assert a.check(caller, "demo:project:update", resource).allowed  # warm: fetch and parse the slice
        singles: list[float] = []
        for _ in range(300):
            start = time.perf_counter()
            a.check(caller, "demo:project:read", resource)
            singles.append((time.perf_counter() - start) * 1000)
        page = [
            Resource("demo::Project", f"p{i}", APP, {"environment": "sandbox" if i % 2 else "prod"}) for i in range(100)
        ]
        assert sum(a.filter(caller, "demo:project:update", page)) == 50
        batches: list[float] = []
        for _ in range(50):
            start = time.perf_counter()
            a.filter(caller, "demo:project:update", page)
            batches.append((time.perf_counter() - start) * 1000)
    print(f"check p95 {p95(singles):.2f} ms; 100-item filter p95 {p95(batches):.2f} ms")
    assert p95(singles) < 10
    assert p95(batches) < 50
