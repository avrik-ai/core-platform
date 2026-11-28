"""Token verification against the shared token fixtures, which the console's real signer wrote (task T019)."""

from __future__ import annotations

import asyncio
import json
import logging
import threading
from datetime import datetime
from typing import Any

import httpx
import jwt
import pytest

import fixtures
from avrik_core_platform.auth import Claims, Verifier
from avrik_core_platform.errors import Unauthenticated

TOKENS = fixtures.load(fixtures.TOKENS_DIR / "tokens.json")
ISSUER = TOKENS["issuer"]


def jwks(name: str) -> dict[str, Any]:
    return fixtures.load(fixtures.TOKENS_DIR / f"jwks-{name}.json")


class Keys:
    """A fake console's key endpoint, counting requests; ``down`` makes it fail."""

    def __init__(self, name: str = "before") -> None:
        self.name = name
        self.requests = 0
        self.down = False
        self.lock = threading.Lock()

    def handler(self, request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/core-platform/v1/auth/jwks"
        with self.lock:
            self.requests += 1
        if self.down:
            return httpx.Response(503)
        return httpx.Response(200, json=jwks(self.name))

    def verifier(self, **options: Any) -> Verifier:
        return Verifier(ISSUER, http=httpx.Client(transport=httpx.MockTransport(self.handler)), **options)


def at(case: dict[str, Any]) -> float:
    return datetime.fromisoformat(case["verifyAt"].replace("Z", "+00:00")).timestamp()


def expected(claims: dict[str, Any], token: str) -> dict[str, Any]:
    # Go's Claims have no credential id, so the fixture's claims leave it out; it's the token's own cid claim.
    payload = jwt.decode(token, options={"verify_signature": False})
    return {
        "subject": claims["sub"],
        "subject_type": claims["sub_type"],
        "org": claims["org"],
        "app": claims.get("app") or None,
        "modules": tuple(claims.get("modules") or ()),
        "via": claims["via"],
        "credential_id": payload.get("cid"),
        "expires_at": claims["exp"],
        "token_id": claims["jti"],
    }


def actual(claims: Claims) -> dict[str, Any]:
    return {
        "subject": claims.subject,
        "subject_type": claims.subject_type,
        "org": claims.org,
        "app": claims.app,
        "modules": claims.modules,
        "via": claims.via,
        "credential_id": claims.credential_id,
        "expires_at": int(claims.expires_at.timestamp()),
        "token_id": claims.token_id,
    }


@pytest.mark.parametrize("case", TOKENS["cases"], ids=[case["name"] for case in TOKENS["cases"]])
def test_every_fixture_case(case: dict[str, Any]) -> None:
    keys = Keys(case["jwks"])
    if case["name"] == "signed-after-rotation":
        # A backend that fetched before the rotation: the console now publishes the new key too.
        keys.name = "after"
    verifier = keys.verifier()
    verifier._now = lambda: at(case)
    if case["name"] == "signed-after-rotation":
        keys.name = "before"
        verifier._keys.fetch()
        keys.name = "after"
    try:
        if case["valid"]:
            assert actual(verifier.verify(case["token"])) == expected(case["claims"], case["token"])
        else:
            with pytest.raises(Unauthenticated):
                verifier.verify(case["token"])
    finally:
        verifier.close()


def test_the_fixtures_cover_every_kind() -> None:
    names = {case["name"] for case in TOKENS["cases"]}
    assert {"valid", "expired", "not-yet-valid", "tampered", "wrong-issuer", "alg-none"} <= names
    assert {"signed-before-rotation", "signed-after-rotation"} <= names


def valid_case() -> dict[str, Any]:
    return next(case for case in TOKENS["cases"] if case["name"] == "valid")


def rotated_case() -> dict[str, Any]:
    return next(case for case in TOKENS["cases"] if case["name"] == "signed-after-rotation")


def test_a_rotated_key_verifies_after_one_refetch() -> None:
    keys = Keys("before")
    verifier = keys.verifier()
    case = rotated_case()
    verifier._now = lambda: at(case)
    verifier._keys.fetch()
    keys.name = "after"
    assert verifier.verify(case["token"]).subject == case["claims"]["sub"]
    assert keys.requests == 2


def test_unknown_keys_refetch_at_most_every_ten_seconds() -> None:
    keys = Keys("before")
    verifier = keys.verifier()
    case = rotated_case()
    verifier._now = lambda: at(case)
    verifier._keys.fetch()  # "before" has no key for this token, and keeps not having it
    results: list[bool] = []

    def attempt() -> None:
        try:
            verifier.verify(case["token"])
            results.append(True)
        except Unauthenticated:
            results.append(False)

    threads = [threading.Thread(target=attempt) for _ in range(100)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert results == [False] * 100
    assert keys.requests == 2  # the first load, then one refetch for the unknown key


def test_the_console_down_keeps_the_last_keys(caplog: pytest.LogCaptureFixture) -> None:
    keys = Keys("before")
    verifier = keys.verifier()
    case = valid_case()
    verifier._now = lambda: at(case)
    verifier.verify(case["token"])
    keys.down = True
    with caplog.at_level(logging.WARNING, "avrik_core_platform"):
        assert verifier._keys.fetch() is False
    assert verifier.verify(case["token"]).org == case["claims"]["org"]
    assert "signing keys failed" in caplog.text


def test_bearer_prefix_and_bad_inputs() -> None:
    keys = Keys("before")
    verifier = keys.verifier()
    case = valid_case()
    verifier._now = lambda: at(case)
    assert verifier.verify(f"Bearer {case['token']}").subject == case["claims"]["sub"]
    for bad in ("", "Bearer ", "not.a.token", "a.b"):
        with pytest.raises(Unauthenticated):
            verifier.verify(bad)


def test_reasons_never_include_the_token() -> None:
    keys = Keys("before")
    verifier = keys.verifier()
    for case in TOKENS["cases"]:
        if case["valid"]:
            continue
        verifier._now = lambda case=case: at(case)
        with pytest.raises(Unauthenticated) as error:
            verifier.verify(case["token"])
        assert case["token"] not in str(error.value)
        assert case["token"].split(".")[1] not in error.value.reason


def test_settings() -> None:
    with pytest.raises(ValueError, match="leeway"):
        Verifier(ISSUER, leeway=61)
    with pytest.raises(ValueError):
        Verifier("console.example.com")
    verifier = Verifier(ISSUER + "/")
    assert verifier.issuer == ISSUER
    verifier.close()


async def test_verify_async_equals_verify() -> None:
    keys = Keys("before")
    verifier = keys.verifier()
    case = valid_case()
    verifier._now = lambda: at(case)
    first = await verifier.verify_async(case["token"])  # fetches the keys off the loop
    assert first == verifier.verify(case["token"])
    results = await asyncio.gather(*(verifier.verify_async(case["token"]) for _ in range(50)))
    assert all(result == first for result in results)
    assert keys.requests == 1
    await verifier.aclose()


def test_claims_have_no_token() -> None:
    keys = Keys("before")
    verifier = keys.verifier()
    case = valid_case()
    verifier._now = lambda: at(case)
    claims = verifier.verify(case["token"])
    assert case["token"] not in repr(claims)
    assert case["token"] not in json.dumps(actual(claims))


def test_any_error_from_the_key_source_keeps_the_last_keys_and_the_refresh_alive() -> None:
    """A database driver's error isn't an HTTP error: it must not end the refresh thread."""
    from typing import cast

    from avrik_core_platform.auth._keys import KeyCache

    class DriverError(Exception):
        pass

    answers: list[bytes | Exception] = [b'{"keys": []}', DriverError("connection lost"), b'{"keys": []}']

    def source() -> bytes:
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    cache = KeyCache("http://unused.invalid", cast("Any", None), 3600.0, source=source)
    try:
        assert cache.fetch() is True
        assert cache.fetch() is False
        assert cache.loaded
        assert cache.fetch() is True
    finally:
        cache.close()


def test_a_cold_cache_fetches_once_per_interval_while_the_console_is_down() -> None:
    from typing import cast

    from avrik_core_platform.auth._keys import KeyCache

    calls = 0
    now = [0.0]

    def source() -> bytes:
        nonlocal calls
        calls += 1
        raise ConnectionError("down")

    cache = KeyCache("http://unused.invalid", cast("Any", None), 3600.0, clock=lambda: now[0], source=source)
    try:
        for _ in range(5):
            assert cache.get("some-kid") is None
        assert calls == 1
        now[0] = 11.0
        assert cache.get("some-kid") is None
        assert calls == 2
    finally:
        cache.close()
