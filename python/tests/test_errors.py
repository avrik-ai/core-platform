"""The error hierarchy (contracts/python-api.md, task T008)."""

from __future__ import annotations

from avrik_core_platform.authz.types import Decision
from avrik_core_platform.errors import (
    ConsoleUnavailable,
    CorePlatformError,
    CredentialRefused,
    NotAllowed,
    RateLimited,
    Unauthenticated,
)


def test_hierarchy() -> None:
    for kind in (Unauthenticated, NotAllowed, ConsoleUnavailable, CredentialRefused, RateLimited):
        assert issubclass(kind, CorePlatformError)
    from avrik_core_platform.cloudaccess import ApiError, NotFound, Unavailable

    assert issubclass(ApiError, CorePlatformError)
    assert issubclass(NotFound, ApiError)
    assert issubclass(Unavailable, ApiError)


def test_attributes() -> None:
    assert Unauthenticated("expired").reason == "expired"
    decision = Decision(allowed=False, refusal="module-off")
    error = NotAllowed(decision)
    assert error.decision is decision
    assert "module-off" in str(error)
    refused = CredentialRefused(401, "unauthenticated", "the key was revoked")
    assert (refused.status, refused.code) == (401, "unauthenticated")
    assert RateLimited(12.0).retry_after == 12.0
    assert RateLimited(None).retry_after is None


def test_messages_carry_reasons_not_secrets() -> None:
    secret = "acp_live_0123456789abcdefSECRET"
    for error in (Unauthenticated("bad signature"), CredentialRefused(401, "unauthenticated"), RateLimited(1.0)):
        assert secret not in str(error)
        assert secret not in repr(error)
