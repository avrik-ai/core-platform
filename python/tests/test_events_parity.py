"""Module events: every shared case gives TypeScript's answer (go/authz/testdata/events.json, research R11).

The fixtures are read in place and never copied. Each case's caller is ``{org, app?}`` or null, where ``app`` is the
App the caller's credential is limited to; backends have no request App and no bound module.
"""

from __future__ import annotations

from typing import Any

import pytest

from avrik_core_platform.authz._bundle import Snapshot
from avrik_core_platform.authz._events import OMITTED, CheckedEvent, EventResource, event_problem
from fixtures import REPO, load

EVENT_FIXTURES = REPO / "go/authz/testdata/events.json"
FIXTURES: dict[str, Any] = load(EVENT_FIXTURES)
CASES: list[dict[str, Any]] = FIXTURES["cases"]
SNAPSHOT = Snapshot(FIXTURES["bundle"])


def test_the_fixtures_are_the_known_format() -> None:
    assert FIXTURES["format"] == 1
    assert len(CASES) >= 50
    assert len({case["name"] for case in CASES}) == len(CASES)


def check(case: dict[str, Any]) -> str | CheckedEvent:
    caller = case["caller"]
    event = case["event"]
    raw = event.get("resource")
    resource = EventResource(raw["type"], raw["id"], raw.get("app")) if raw is not None else None
    return event_problem(
        SNAPSHOT,
        caller_org=caller["org"] if caller is not None else None,
        credential_app=caller.get("app") if caller is not None else None,
        org=event.get("org"),
        app=event.get("app"),
        action=event["action"],
        resource=resource,
        details=event.get("details", OMITTED),
    )


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_case(case: dict[str, Any]) -> None:
    expected = case["result"]
    answer = check(case)
    if expected["ok"]:
        assert isinstance(answer, CheckedEvent), answer
        assert (answer.module, answer.org, answer.app_id or "", answer.canonical) == (
            expected["module"],
            expected["org"],
            expected["app"],
            expected["canonical"],
        )
    else:
        assert answer == expected["reason"]
