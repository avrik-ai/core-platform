"""Decision records: Go's line, and the console's rules (task T011)."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest

from avrik_core_platform.authz._records import DecisionItem, DecisionRecord, error_text, rfc3339
from fixtures import DATA

ORG = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e01"
APP = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e02"
USER = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e03"
SA = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e04"
AT = datetime(2026, 11, 12, 10, 30, 0, 123456, tzinfo=UTC)


def sample_records() -> list[DecisionRecord]:
    """The records go/authz wrote to tests/data/go-spool-sample.spool, built in Python."""
    return [
        DecisionRecord(
            id="019a7b5e-1c00-7000-8000-000000000001",
            org_id=ORG,
            app_id=APP,
            at=AT,
            principal_type="user",
            principal_id=USER,
            action="compliance:policy:update",
            resource_type="compliance::Policy",
            resource_id="p-1",
            allowed=True,
            policies=("a", "b"),
        ),
        DecisionRecord(
            id="019a7b5e-1c00-7000-8000-000000000002",
            org_id=ORG,
            at=AT - timedelta(microseconds=123456),
            principal_type="service_account",
            principal_id=SA,
            action="platform:org:read",
            resource_type="platform::Org",
            resource_id=ORG,
            allowed=False,
            error="module-off",
        ),
        DecisionRecord(
            id="019a7b5e-1c00-7000-8000-000000000003",
            org_id=ORG,
            app_id=APP,
            at=AT + timedelta(milliseconds=500),
            principal_type="user",
            principal_id=USER,
            action="compliance:policy:read",
            resource_type="compliance::Policy",
            resource_id="",
            allowed=False,
            policies=("x",),
            items=(
                DecisionItem("compliance::Policy", 'p<1>&"q"', True, ("x",)),
                DecisionItem("compliance::Policy", "p-é- ", False, (), "e1: boom\twith\ttabs"),
            ),
        ),
        DecisionRecord(
            id="019a7b5e-1c00-7000-8000-000000000004",
            org_id=ORG,
            at=AT.replace(microsecond=0),
            principal_type="user",
            principal_id=USER,
            action="compliance:policy:delete",
            resource_type="compliance::Policy",
            resource_id="p-2",
            allowed=False,
            error="y" * 2100,
        ),
    ]


def test_lines_equal_gos() -> None:
    go_lines = (DATA / "go-spool-sample.spool").read_text().splitlines()
    assert [record.to_json() for record in sample_records()] == go_lines


def test_time_format() -> None:
    assert rfc3339(datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)) == "2026-01-02T03:04:05Z"
    assert rfc3339(datetime(2026, 1, 2, 3, 4, 5, 100000, tzinfo=UTC)) == "2026-01-02T03:04:05.1Z"
    assert rfc3339(datetime(2026, 1, 2, 4, 4, 5, tzinfo=UTC).astimezone()) == "2026-01-02T04:04:05Z"


def test_error_text_is_cut_not_refused() -> None:
    assert len(error_text("y" * 2100)) == 2000
    cut = error_text("é" * 1500)
    assert len(cut.encode()) <= 2000
    assert cut == "é" * 1000
    line = json.loads(sample_records()[3].to_json())
    assert len(line["error"]) == 2000


VALID = sample_records()[0]
BATCH = sample_records()[2]


@pytest.mark.parametrize(
    ("change", "problem"),
    [
        ({"org_id": "not-a-uuid"}, "the org id isn't a UUID"),
        ({"app_id": "app-1"}, "the App id isn't a UUID"),
        ({"principal_type": "team"}, "the principal must be a user or a service account"),
        ({"principal_id": "u1"}, "the principal id isn't a UUID"),
        ({"action": "Compliance:x"}, '"Compliance:x" isn\'t an action id'),
        ({"action": "compliance:" + "x" * 200}, "isn't an action id"),
        ({"resource_type": "compliance::policy"}, '"compliance::policy" isn\'t a resource type'),
        ({"resource_id": ""}, "the resource id must be 1 to 200 characters"),
        ({"resource_id": "p" * 201}, "the resource id must be 1 to 200 characters"),
    ],
)
def test_each_rule_refuses(change: dict[str, str], problem: str) -> None:
    assert problem in replace(VALID, **change).problem()  # pyright: ignore[reportArgumentType]


def test_valid_records_pass() -> None:
    assert VALID.problem() == ""
    assert BATCH.problem() == ""
    assert replace(VALID, app_id="").problem() == ""
    assert replace(VALID, principal_type="service_account").problem() == ""
    assert replace(VALID, resource_id="p" * 200, action="a:" + "b" * 198).problem() == ""


def test_batch_rules() -> None:
    item = DecisionItem("compliance::Policy", "p", True)
    assert replace(BATCH, items=(item,) * 200).problem() == ""
    assert replace(BATCH, items=(item,) * 201).problem() == "a batch has at most 200 items"
    other = DecisionItem("compliance::Rule", "p", True)
    assert replace(BATCH, items=(item, other)).problem() == "every item in a batch must have the batch's resource type"
    empty = DecisionItem("compliance::Policy", "", True)
    assert replace(BATCH, items=(empty,)).problem() == "each item's resource id must be 1 to 200 characters"


def test_go_keeps_the_same_sample_in_its_module() -> None:
    """go/authz tests a copy of the sample, so the module's tests run where it's downloaded on its own."""
    from fixtures import REPO

    copy = REPO / "go" / "authz" / "testdata" / "decision-spool-sample.spool"
    assert copy.read_bytes() == (DATA / "go-spool-sample.spool").read_bytes()
