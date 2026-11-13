"""Every case in the shared authorization fixtures gets the console's decision (SC-001, FR-008, task T025)."""

from __future__ import annotations

from typing import Any

import httpx
import pytest

import fixtures
from avrik_core_platform.authz import Authorizer, Resource
from avrik_core_platform.authz._bundle import Snapshot
from avrik_core_platform.authz._decide import decide
from avrik_core_platform.authz._loader import LoadInput, Located, Principal
from fakes import BASE, CREDENTIAL, MemorySink, claims

FIXTURES = fixtures.load(fixtures.AUTHZ_FIXTURES)
INPUT_CHECKS = {"unknown-action", "action-not-for-type", "unknown-resource-type", "app-required"}
CASES = [(scenario, request) for scenario in FIXTURES["scenarios"] for request in scenario["requests"]]


def located(resource: dict[str, Any]) -> Located:
    return Located(
        resource["type"],
        resource["id"],
        resource.get("app") or "",
        resource.get("attributes") or {},
        resource.get("tags") or {},
        resource.get("createdBy") or "",
    )


@pytest.mark.parametrize(("scenario", "request_"), CASES, ids=[f"{s['name']} / {r['name']}" for s, r in CASES])
def test_the_loader_matches_the_console(scenario: dict[str, Any], request_: dict[str, Any]) -> None:
    snapshot = Snapshot(scenario["bundle"])
    item = LoadInput(
        Principal(request_["principal"]["type"], request_["principal"]["id"]),
        request_["action"],
        located(request_["resource"]),
        request_["credentialApp"],
        request_["requestApp"],
    )
    outcome = decide(snapshot, [item])[0].outcome
    assert (outcome.decision, list(outcome.policies), outcome.reason) == (
        request_["decision"],
        sorted(request_["policies"]),
        request_["reason"],
    )


def test_every_scenario_decided_in_one_batch_matches() -> None:
    """The whole scenario at once, as filter groups requests by App: the same answers as one at a time."""
    for scenario in FIXTURES["scenarios"]:
        snapshot = Snapshot(scenario["bundle"])
        items = [
            LoadInput(
                Principal(r["principal"]["type"], r["principal"]["id"]),
                r["action"],
                located(r["resource"]),
                r["credentialApp"],
                r["requestApp"],
            )
            for r in scenario["requests"]
        ]
        got = [(d.outcome.decision, list(d.outcome.policies)) for d in decide(snapshot, items)]
        assert got == [(r["decision"], sorted(r["policies"])) for r in scenario["requests"]], scenario["name"]


def test_through_the_public_authorizer() -> None:
    """Every case a backend can make (no request App: that's the console's own URL), through Authorizer.check."""
    ran = 0
    for scenario in FIXTURES["scenarios"]:
        bundle = scenario["bundle"]

        def handler(request: httpx.Request, bundle: dict[str, Any] = bundle) -> httpx.Response:
            return httpx.Response(200, json=bundle, headers={"etag": '"v"'})

        sink = MemorySink()
        with Authorizer(BASE, CREDENTIAL, audit=sink, http=httpx.Client(transport=httpx.MockTransport(handler))) as a:
            for request in scenario["requests"]:
                if request["requestApp"]:
                    continue
                resource = request["resource"]
                caller = claims(
                    request["principal"]["id"],
                    bundle["org"],
                    request["credentialApp"] or None,
                    request["principal"]["type"],
                )
                decision = a.check(
                    caller,
                    request["action"],
                    Resource(
                        resource["type"],
                        resource["id"],
                        resource.get("app") or None,
                        resource.get("attributes") or {},
                        resource.get("tags") or {},
                        resource.get("createdBy") or None,
                    ),
                )
                name = f"{scenario['name']} / {request['name']}"
                assert decision.allowed == (request["decision"] == "allow"), name
                if decision.refusal is None:
                    assert list(decision.policies) == sorted(request["policies"]), name
                    assert decision.error is None, name
                else:
                    assert request["decision"] == "not-found", name
                    # The console refuses undeclared inputs before its gates (access.ts), as the authorizer does; the
                    # loader-only fixtures can then name a later gate's reason for the same not-found.
                    assert decision.refusal == request["reason"] or decision.refusal in INPUT_CHECKS, name
                ran += 1
        assert len(sink.records) == sum(1 for r in scenario["requests"] if not r["requestApp"])
    print(f"{len(CASES)} fixture cases through the loader, {ran} through Authorizer.check")
    assert ran >= 25


def test_the_fixtures_have_cases() -> None:
    assert len(CASES) >= 25
