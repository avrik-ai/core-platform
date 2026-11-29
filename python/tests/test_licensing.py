"""Licensing against the shared license fixtures (SC-001, FR-024, FR-025, task T050)."""

from __future__ import annotations

import socket
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

import fixtures
from avrik_core_platform.licensing import Check, stage_of, verify

FIXTURES = fixtures.load(fixtures.LICENSE_FIXTURES)


def as_json(check: Check) -> dict[str, Any]:
    if not check.licensed:
        return {"licensed": False, "reason": check.reason}
    limits: dict[str, Any] = {}
    if check.limits.seats is not None:
        limits["seats"] = check.limits.seats
    if check.limits.apps is not None:
        limits["apps"] = check.limits.apps

    def stamp(value: datetime | None) -> str:
        if value is None:
            return "0001-01-01T00:00:00.000Z"
        return value.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.") + f"{value.microsecond // 1000:03d}Z"

    return {
        "licensed": True,
        "stage": check.stage,
        "endsAt": stamp(check.ends_at),
        "nextStageAt": stamp(check.next_stage_at),
        "limits": limits,
        "edition": check.edition,
        "licenseId": check.license_id,
        "customer": check.customer,
    }


@pytest.mark.parametrize("case", FIXTURES["cases"], ids=[case["name"] for case in FIXTURES["cases"]])
def test_every_fixture_case(case: dict[str, Any]) -> None:
    options = case["options"]
    got = verify(
        case["token"],
        module=options["module"],
        org_id=options.get("orgId") or None,
        installation_id=options.get("installationId") or None,
        now=datetime.fromisoformat(options["now"].replace("Z", "+00:00")),
        test_keys=FIXTURES["publicJwks"],
    )
    assert as_json(got) == case["expected"]


def test_the_fixtures_have_cases() -> None:
    assert len(FIXTURES["cases"]) >= 25


def test_the_products_keys_verify_its_license_keys() -> None:
    case = next(c for c in FIXTURES["cases"] if c["expected"]["licensed"])
    options = case["options"]
    now = datetime.fromisoformat(options["now"].replace("Z", "+00:00"))
    org_id = options.get("orgId") or None
    without = verify(case["token"], module=options["module"], org_id=org_id, now=now)
    assert (without.licensed, without.reason) == (False, "unknown-signer")
    product = verify(case["token"], module=options["module"], org_id=org_id, now=now, keys=FIXTURES["publicJwks"])
    assert product.licensed


def test_test_signed_keys_need_the_test_keys_passed_in(monkeypatch: pytest.MonkeyPatch) -> None:
    case = next(c for c in FIXTURES["cases"] if c["expected"]["licensed"])
    options = case["options"]
    now = datetime.fromisoformat(options["now"].replace("Z", "+00:00"))
    monkeypatch.setenv("CORE_PLATFORM_LICENSE_TEST_KEYS", str(FIXTURES["publicJwks"]))
    refused = verify(case["token"], module=options["module"], org_id=options.get("orgId") or None, now=now)
    assert (refused.licensed, refused.reason) == (False, "unknown-signer")


def test_stage_boundaries() -> None:
    end = datetime(2027, 6, 1, tzinfo=UTC)
    assert stage_of(end, 0, 0, end) == ("locked", None)
    assert stage_of(None) == ("active", None)
    day = timedelta(days=1)
    assert stage_of(end, 14, 30, end - 31 * day) == ("active", end - 30 * day)
    assert stage_of(end, 14, 30, end - 30 * day) == ("expiring", end)
    assert stage_of(end, 14, 30, end) == ("grace", end + 14 * day)
    assert stage_of(end, 14, 30, end + 14 * day) == ("read-only", end + 44 * day)
    assert stage_of(end, 14, 30, end + 44 * day) == ("locked", None)


def test_no_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("licensing made a network connection")

    monkeypatch.setattr(socket, "create_connection", refuse)
    monkeypatch.setattr(socket.socket, "connect", refuse)
    for case in FIXTURES["cases"]:
        options = case["options"]
        verify(case["token"], module=options["module"], now=datetime.now(UTC), test_keys=FIXTURES["publicJwks"])
