"""What the console refuses before deciding, and the gates (FR-009, FR-014, task T026)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from avrik_core_platform.authz import Authorizer, Resource
from fakes import APP, BASE, CREDENTIAL, ORG, POLICY, SET, USER, FakeConsole, MemorySink, bundle, claims

POLICY_RESOURCE = Resource("compliance::Policy", "p1", APP)


def authorizer(console: FakeConsole, sink: MemorySink | None = None) -> Authorizer:
    return Authorizer(BASE, CREDENTIAL, audit=sink or MemorySink(), http=console.http())


def check(changes: dict[str, Any], action: str, resource: Resource, **who: Any) -> tuple[bool, str | None, str | None]:
    console = FakeConsole()
    console.set_bundle(bundle(**changes))
    with authorizer(console) as a:
        decision = a.check(claims(**who), action, resource)
    return decision.allowed, decision.refusal, decision.error


def test_allowed_for_reference() -> None:
    assert check({}, "compliance:policy:update", POLICY_RESOURCE) == (True, None, None)


@pytest.mark.parametrize(
    ("action", "resource", "refusal"),
    [
        ("compliance:policy:delete", POLICY_RESOURCE, "unknown-action"),
        ("compliance:policy:read", Resource("compliance::Secret", "s1", APP), "action-not-for-type"),
        ("compliance:rule:read", Resource("compliance::Rule", "r1", APP), None),
        ("compliance:policy:read", Resource("compliance::Policy", "p1"), "app-required"),
    ],
)
def test_input_checks(action: str, resource: Resource, refusal: str | None) -> None:
    allowed, got, _ = check({}, action, resource)
    if refusal is None:
        assert got != "app-required"  # org-or-app types don't need an App
    else:
        assert (allowed, got) == (False, refusal)


def test_a_check_must_pass_the_attributes_its_type_requires() -> None:
    required = {"requiredAttributes": {"compliance::Policy": ["environment"]}}
    stated = Resource("compliance::Policy", "p1", APP, {"environment": "production"})
    assert check(required, "compliance:policy:update", POLICY_RESOURCE) == (False, "attribute-required", None)
    assert check(required, "compliance:policy:update", stated) == (True, None, None)


def test_unknown_resource_type() -> None:
    actions = [{"id": "compliance:thing:read", "parents": [], "appliesTo": ["compliance::Thing"]}]
    assert check({"actions": actions}, "compliance:thing:read", Resource("compliance::Thing", "t", APP)) == (
        False,
        "unknown-resource-type",
        None,
    )


def test_bundles_from_older_consoles_decide_without_those_checks() -> None:
    old = bundle()
    for action in old["actions"]:
        del action["appliesTo"]
    del old["resourceTypes"]
    allowed, refusal, _ = check(
        {"actions": old["actions"], "resourceTypes": None}, "compliance:policy:update", POLICY_RESOURCE
    )
    assert (allowed, refusal) == (True, None)
    allowed, refusal, _ = check({"actions": old["actions"]}, "compliance:policy:delete", POLICY_RESOURCE)
    assert (allowed, refusal) == (False, None)  # no declarations to refuse it: Cedar denies it instead


def test_unknown_fields_are_ignored() -> None:
    changes = bundle()
    changes["somethingNew"] = {"a": [1, 2]}
    changes["actions"][1]["newField"] = "x"
    assert check(
        {"somethingNew": changes["somethingNew"], "actions": changes["actions"]},
        "compliance:policy:update",
        POLICY_RESOURCE,
    ) == (
        True,
        None,
        None,
    )


def test_a_policy_that_errors_denies() -> None:
    erroring = (
        f'permit (principal in platform::PermissionSet::"{SET}", action, resource) when {{ resource.missing == "x" }};'
    )
    allowed, refusal, error = check({"policies": {POLICY: erroring}}, "compliance:policy:update", POLICY_RESOURCE)
    assert (allowed, refusal) == (False, None)
    assert error is not None
    assert error.startswith(f"{POLICY}: ")


def test_platform_org_and_app() -> None:
    org_policy = (
        f'permit (principal, action == platform::Action::"platform:org:read", resource == platform::Org::"{ORG}");'
    )
    app_policy = (
        f'permit (principal, action == platform::Action::"platform:app:read", resource in platform::Org::"{ORG}");'
    )
    changes = {
        "policies": {POLICY: org_policy, "p2": app_policy},
        "permissionSets": {SET: [POLICY, "p2"]},
        "actions": [
            {"id": "platform:org:read", "parents": [], "appliesTo": ["platform::Org"]},
            {"id": "platform:app:read", "parents": [], "appliesTo": ["platform::App"]},
        ],
    }
    assert check(changes, "platform:org:read", Resource("platform::Org"))[0]  # the id is the org's own
    assert check(changes, "platform:app:read", Resource("platform::App", APP))[0]  # app_id defaults to the id


NOW = datetime.now(UTC)


def stamp(at: datetime) -> str:
    return at.isoformat().replace("+00:00", "Z")


def paid(**terms: Any) -> dict[str, Any]:
    return {
        "paidModules": ["compliance"],
        "entitlements": {"compliance": None},
        "licensing": {"compliance": {"readOnlyAt": None, "lockedAt": None, **terms}},
    }


@pytest.mark.parametrize(
    ("changes", "action", "refusal"),
    [
        ({"paidModules": ["compliance"], "entitlements": {}}, "compliance:policy:read", "module-not-entitled"),
        (paid(lockedAt=stamp(NOW - timedelta(days=1))), "compliance:policy:read", "module-not-entitled"),
        (paid(readOnlyAt=stamp(NOW - timedelta(days=1))), "compliance:policy:update", "module-read-only"),
        (paid(readOnlyAt=stamp(NOW - timedelta(days=1))), "compliance:policy:read", None),
        (paid(seats=[]), "compliance:policy:read", "module-no-seat"),
        (paid(seats=[USER]), "compliance:policy:read", None),
        (paid(overLimitApps=[APP]), "compliance:policy:read", "module-over-limit"),
        ({"appModules": {APP: []}}, "compliance:policy:read", "module-off"),
    ],
)
def test_module_gates(changes: dict[str, Any], action: str, refusal: str | None) -> None:
    allowed, got, _ = check(changes, action, POLICY_RESOURCE)
    assert got == refusal
    assert allowed == (refusal is None)


def extension(use: str, **changes: Any) -> dict[str, Any]:
    """The policy update action as an extension's action that needs the licensed feature "sso"."""
    return {"extensionActions": {"compliance:policy:update": {"feature": "sso", "use": use}}, **changes}


SSO = {"readOnlyAt": None, "lockedAt": None}


@pytest.mark.parametrize(
    ("changes", "refusal"),
    [
        (extension("change", paidModules=["sso"], entitlements={}), "module-not-entitled"),
        (extension("change", paidModules=["sso"], entitlements={"sso": None}, licensing={"sso": SSO}), None),
        (
            extension(
                "change",
                paidModules=["sso"],
                entitlements={"sso": None},
                licensing={"sso": {**SSO, "readOnlyAt": stamp(NOW - timedelta(days=1))}},
            ),
            "module-read-only",
        ),
        (
            extension(
                "change",
                paidModules=["sso"],
                entitlements={"sso": None},
                licensing={"sso": {**SSO, "lockedAt": stamp(NOW - timedelta(days=1))}},
            ),
            "module-not-entitled",
        ),
        # Reading and removing what the feature set up never needs the license.
        (extension("read", paidModules=["sso"], entitlements={}), None),
        (extension("remove", paidModules=["sso"], entitlements={}), None),
    ],
)
def test_an_extensions_action_needs_its_licensed_feature(changes: dict[str, Any], refusal: str | None) -> None:
    allowed, got, _ = check(changes, "compliance:policy:update", POLICY_RESOURCE)
    assert got == refusal
    assert allowed == (refusal is None)


def test_location_gates() -> None:
    other_app = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e99"
    assert check({}, "compliance:policy:read", Resource("compliance::Policy", "p", other_app))[1] == "app-not-in-org"
    assert (
        check(
            {"disabled": {"users": [], "apps": [APP], "teams": [], "serviceAccounts": []}},
            "compliance:policy:read",
            POLICY_RESOURCE,
        )[1]
        == "app-not-in-org"
    )
    assert (
        check(
            {"apps": [APP, other_app], "appModules": {APP: ["compliance"], other_app: ["compliance"]}},
            "compliance:policy:read",
            Resource("compliance::Policy", "p", other_app),
            app=APP,
        )[1]
        == "outside-credential-app"
    )


def test_refusals_are_recorded_with_their_reason() -> None:
    console = FakeConsole()
    sink = MemorySink()
    console.set_bundle(bundle(appModules={APP: []}))
    with authorizer(console, sink) as a:
        a.check(claims(), "compliance:policy:read", POLICY_RESOURCE)
    assert sink.records[0].error == "module-off"
    assert sink.records[0].allowed is False
