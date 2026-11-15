"""A fake console for unit tests: bundles with ETags, the decisions endpoint, delays and outages."""

from __future__ import annotations

import copy
import json
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx

from avrik_core_platform.auth import Claims

BASE = "https://console.example.com"
CREDENTIAL = "acb_test1234_0123456789abcdef0123456789abcdef"
ORG = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e01"
APP = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e02"
USER = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e03"
OTHER_USER = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e05"
ROLE = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e10"
SET = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e11"
POLICY = "0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e12"


def claims(subject: str = USER, org: str = ORG, app: str | None = None, kind: str = "user") -> Claims:
    return Claims(
        subject=subject,
        subject_type=kind,  # pyright: ignore[reportArgumentType]
        org=org,
        app=app,
        modules=(),
        via="session",
        credential_id=None,
        expires_at=datetime.now(UTC) + timedelta(minutes=15),
        token_id="t",
    )


def bundle(org: str = ORG, version: str = "1", **changes: Any) -> dict[str, Any]:
    """A small org: one App with the compliance module on, and one role that may read and update compliance policies."""
    value: dict[str, Any] = {
        "format": 1,
        "org": org,
        "version": version,
        "policies": {
            POLICY: (
                f'permit (principal in platform::PermissionSet::"{SET}", action in '
                '[platform::Action::"compliance:policy:read", platform::Action::"compliance:policy:update"], resource);'
            )
        },
        "system": [],
        "guardrails": [],
        "permissionSets": {SET: [POLICY]},
        "roles": {ROLE: [SET]},
        "assignments": [{"id": "a1", "role": ROLE, "user": USER, "app": None}],
        "teams": {},
        "apps": [APP],
        "appModules": {APP: ["compliance"]},
        "disabled": {"users": [], "apps": [], "teams": [], "serviceAccounts": []},
        "actions": [
            {"id": "compliance:policy:read", "parents": [], "level": "read", "appliesTo": ["compliance::Policy"]},
            {"id": "compliance:policy:update", "parents": [], "level": "write", "appliesTo": ["compliance::Policy"]},
            {"id": "compliance:rule:read", "parents": [], "level": "read", "appliesTo": ["compliance::Rule"]},
        ],
        "resourceTypes": {"compliance::Policy": "app", "compliance::Rule": "org-or-app"},
        "events": [
            {"id": "compliance:policy:publish", "resourceTypes": ["compliance::Policy"]},
            {"id": "compliance:rule:sync", "resourceTypes": ["compliance::Rule"]},
            {"id": "compliance:sync:run", "resourceTypes": []},
        ],
        "labels": {
            "policies": {
                POLICY: {"kind": "rule", "permissionSetId": SET, "permissionSet": "Policy editors", "rule": "r1"}
            },
            "roles": {ROLE: "Compliance editor"},
            "permissionSets": {SET: "Policy editors"},
            "teams": {},
            "apps": {APP: "Production"},
        },
    }
    value.update(changes)
    return value


class FakeConsole:
    def __init__(self) -> None:
        self.bundles: dict[str, dict[str, Any]] = {ORG: bundle()}
        self.lock = threading.Lock()
        self.bundle_requests: list[httpx.Request] = []
        self.decision_requests = 0
        self.records: list[dict[str, Any]] = []
        self.event_requests = 0
        self.events: list[dict[str, Any]] = []
        self.events_missing = False  # an older console, without /authz/events: 404
        self.events_down = False
        self.refuse_event: Callable[[dict[str, Any]], str | None] = lambda _event: None
        self.delay = 0.0
        self.down = False
        self.decisions_down = False
        # Records the console refuses as invalid, by a test of the record, with the reason.
        self.refuse: Callable[[dict[str, Any]], str | None] = lambda _record: None
        self.refuse_without_index = False
        self.inflight = 0
        self.max_inflight = 0

    def handler(self, request: httpx.Request) -> httpx.Response:
        with self.lock:
            self.inflight += 1
            self.max_inflight = max(self.max_inflight, self.inflight)
        try:
            if self.delay:
                time.sleep(self.delay)
            return self._answer(request)
        finally:
            with self.lock:
                self.inflight -= 1

    def _answer(self, request: httpx.Request) -> httpx.Response:
        if request.headers.get("authorization") != f"Bearer {CREDENTIAL}":
            return httpx.Response(401, json={"error": "unauthenticated", "message": "no"})
        path = request.url.path
        if path.startswith("/api/core-platform/v1/authz/bundles/"):
            with self.lock:
                self.bundle_requests.append(request)
            if self.down:
                return httpx.Response(503, json={"error": "unavailable", "message": "down"})
            org = path.rsplit("/", 1)[1]
            found = self.bundles.get(org)
            if found is None:
                return httpx.Response(404, json={"error": "not_found", "message": "Not found."})
            etag = f'"{found["version"]}"'
            if request.headers.get("if-none-match") == etag:
                return httpx.Response(304)
            return httpx.Response(200, json=found, headers={"etag": etag})
        if path == "/api/core-platform/v1/authz/decisions":
            with self.lock:
                self.decision_requests += 1
            if self.decisions_down or self.down:
                return httpx.Response(503, json={"error": "unavailable", "message": "down"})
            records = json.loads(request.content)["records"]
            # The console refuses what isn't a decision record, such as a module event.
            strays = [{"index": i, "reason": "not a decision"} for i, r in enumerate(records) if "decision" not in r]
            if strays:
                return httpx.Response(422, json={"error": "invalid", "message": "bad", "problems": strays})
            if self.refuse_without_index:
                return httpx.Response(422, json={"error": "invalid", "message": "bad", "problems": []})
            problems = [
                {"index": index, "reason": reason}
                for index, record in enumerate(records)
                if (reason := self.refuse(record)) is not None
            ]
            if problems:
                return httpx.Response(422, json={"error": "invalid", "message": "bad", "problems": problems})
            with self.lock:
                self.records.extend(records)
            return httpx.Response(202, json={"accepted": len(records)})
        if path == "/api/core-platform/v1/authz/events":
            with self.lock:
                self.event_requests += 1
            if self.events_missing:
                return httpx.Response(404, json={"error": "not_found", "message": "Not found."})
            if self.events_down or self.down:
                return httpx.Response(503, json={"error": "unavailable", "message": "down"})
            events = json.loads(request.content)["records"]
            problems = [
                {"index": index, "reason": reason}
                for index, event in enumerate(events)
                if (reason := self.refuse_event(event)) is not None
            ]
            if problems:
                return httpx.Response(422, json={"error": "invalid", "message": "bad", "problems": problems})
            with self.lock:
                self.events.extend(events)
            return httpx.Response(202, json={"accepted": len(events)})
        return httpx.Response(404)

    def http(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self.handler))

    def set_bundle(self, value: dict[str, Any]) -> None:
        with self.lock:
            self.bundles[value["org"]] = copy.deepcopy(value)

    def record_ids(self) -> list[str]:
        with self.lock:
            return [record["id"] for record in self.records]

    def event_ids(self) -> list[str]:
        with self.lock:
            return [event["id"] for event in self.events]


class MemorySink:
    """A durable sink in memory, for tests that don't need the spool. It takes module events too."""

    def __init__(self) -> None:
        self.records: list[Any] = []
        self.events: list[bytes] = []
        self.fail: Exception | None = None
        self.closed = False

    def record(self, record: Any) -> None:
        if self.fail is not None:
            raise self.fail
        self.records.append(record)

    def record_event(self, line: bytes) -> None:
        if self.fail is not None:
            raise self.fail
        self.events.append(line)

    def close(self, timeout: float) -> None:
        self.closed = True


class Issuer:
    """Signs tokens as the console does (EdDSA, iss = aud = the base URL), and serves its key set."""

    def __init__(self, issuer: str = BASE) -> None:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
        from jwt.algorithms import OKPAlgorithm

        self.issuer = issuer
        self.key = Ed25519PrivateKey.generate()
        jwk = json.loads(OKPAlgorithm.to_jwk(self.key.public_key()))
        jwk.update({"kid": "test-key", "alg": "EdDSA"})
        self.jwks = {"keys": [jwk]}

    def sign(self, subject: str = USER, org: str = ORG, app: str | None = APP, life: int = 900, **extra: Any) -> str:
        import jwt

        now = int(time.time())
        claims = {
            "sub": subject,
            "sub_type": "user",
            "org": org,
            "app": app,
            "modules": ["compliance"],
            "via": "session",
            "jti": f"jti-{now}",
            "iat": now,
            "exp": now + life,
            "iss": self.issuer,
            "aud": self.issuer,
            **extra,
        }
        return jwt.encode(claims, self.key, algorithm="EdDSA", headers={"kid": "test-key"})

    def handler(self, request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=self.jwks)

    def verifier(self) -> Any:
        from avrik_core_platform.auth import Verifier

        return Verifier(self.issuer, http=httpx.Client(transport=httpx.MockTransport(self.handler)))
