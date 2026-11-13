"""No token, credential or cloud secret appears in logs, exceptions, repr() or spool files (task T058)."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import httpx
import pytest

from avrik_core_platform.authz import Authorizer, Resource
from avrik_core_platform.cloudaccess import CloudAccess
from avrik_core_platform.errors import CorePlatformError
from avrik_core_platform.tokens import ServiceTokens
from fakes import APP, BASE, CREDENTIAL, FakeConsole, Issuer, claims

KEY = "acp_secret12_SECRETSECRETSECRETSECRETSECRETSECRET"
CLOUD_TOKEN = "eyJcloud-caller-token-SECRET"
AWS_SECRET = "AWSSECRETwJalrXUtnFEMIK7MDENG"
AWS_SESSION = "AWSSESSIONFwoGZXIvYXdzEXAMPLE"


def secrets(token: str) -> list[str]:
    return [KEY, CREDENTIAL, CLOUD_TOKEN, AWS_SECRET, AWS_SESSION, token, token.split(".")[2]]


def every_failure(tmp_path: Path, token: str) -> list[Any]:
    """Runs each module's error paths, and returns what they produced: exceptions, answers and objects."""
    produced: list[Any] = []

    def failing(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"refused while sending {KEY} {CREDENTIAL} {CLOUD_TOKEN}")

    for status in (401, 404, 429, 500):
        console = httpx.MockTransport(
            lambda _r, status=status: httpx.Response(status, json={"error": "x", "message": "m"})
        )
        tokens = ServiceTokens(BASE, KEY, http=httpx.Client(transport=console))
        produced.append(tokens)
        try:
            tokens.get()
        except CorePlatformError as error:
            produced.append(error)
    try:
        ServiceTokens(BASE, KEY, http=httpx.Client(transport=httpx.MockTransport(failing))).get()
    except CorePlatformError as error:
        produced.append(error)

    def granted(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "accountId": "a",
                "providerAccountId": "1",
                "regions": None,
                "expiresAt": "2099-01-01T00:00:00Z",
                "aws": {"accessKeyId": "ASIA", "secretAccessKey": AWS_SECRET, "sessionToken": AWS_SESSION},
            },
        )

    cloud = CloudAccess(BASE, CLOUD_TOKEN, http=httpx.Client(transport=httpx.MockTransport(granted)))
    produced += [cloud, cloud.access("a", APP, "x:y:z")]
    for status in (404, 503, 401):
        transport = httpx.MockTransport(
            lambda _r, status=status: httpx.Response(status, json={"error": "e", "message": "m"})
        )
        try:
            CloudAccess(BASE, CLOUD_TOKEN, http=httpx.Client(transport=transport)).access("a", APP, "x:y:z")
        except CorePlatformError as error:
            produced.append(error)
    try:
        CloudAccess(BASE, CLOUD_TOKEN, http=httpx.Client(transport=httpx.MockTransport(failing))).access("a", APP, "x")
    except CorePlatformError as error:
        produced.append(error)

    console = FakeConsole()
    console.refuse = lambda _record: "refused"
    authorizer = Authorizer(BASE, CREDENTIAL, spool_dir=str(tmp_path), http=console.http())
    produced.append(authorizer)
    produced.append(authorizer.check(claims(), "compliance:policy:read", Resource("compliance::Policy", "p1", APP)))
    console.down = True
    produced.append(
        authorizer.check(
            claims(org="0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e77"),
            "compliance:policy:read",
            Resource("compliance::Policy", "p1", APP),
        )
    )
    assert authorizer._spool is not None
    assert authorizer._spool.sender is not None
    try:
        authorizer._spool.sender.flush(10**9)
    except Exception as error:
        produced.append(error)
    authorizer.close(timeout=1)

    issuer = Issuer()
    verifier = issuer.verifier()
    produced.append(verifier)
    for bad in (token[:-4] + "AAAA", issuer.sign(life=-300), "Bearer " + token + "x"):
        try:
            verifier.verify(bad)
        except CorePlatformError as error:
            produced.append(error)
    produced.append(verifier.verify(issuer.sign()))
    verifier.close()
    return produced


def test_nothing_leaks(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    token = Issuer().sign()
    with caplog.at_level(logging.DEBUG):
        produced = every_failure(tmp_path, token)
    texts = [caplog.text]
    for item in produced:
        texts += [repr(item), str(item)]
        cause = getattr(item, "__cause__", None)
        if cause is not None:
            texts += [repr(cause), str(cause)]
    for path in tmp_path.rglob("*"):
        if path.is_file():
            texts.append(path.read_text(errors="replace"))
    leaked = [secret for secret in secrets(token) for text in texts if secret in text]
    assert leaked == []
