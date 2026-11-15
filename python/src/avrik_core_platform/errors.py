"""The SDK's exceptions (contracts/python-api.md, "Errors").

Messages never contain a token, a credential or cloud credentials: callers pass reasons, not secrets.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .authz.types import Decision

__all__ = [
    "ConsoleUnavailable",
    "CorePlatformError",
    "CredentialRefused",
    "EventRefused",
    "NotAllowed",
    "RateLimited",
    "Unauthenticated",
]


class CorePlatformError(Exception):
    """The base of every exception the SDK raises on purpose."""


class Unauthenticated(CorePlatformError):
    """A missing, invalid or expired token. Answer 401 (or gRPC UNAUTHENTICATED), never an authorization denial."""

    def __init__(self, reason: str) -> None:
        super().__init__(f"unauthenticated: {reason}")
        self.reason = reason


class NotAllowed(CorePlatformError):
    """``require()`` on a denied or failed check. Answer 404 (or gRPC NOT_FOUND), the same as a missing resource."""

    def __init__(self, decision: Decision) -> None:
        detail = decision.error or decision.refusal or "denied"
        super().__init__(f"not allowed: {detail}")
        self.decision = decision


class EventRefused(CorePlatformError):
    """A module event that can't be recorded (feature 011). ``reason`` is one of the reasons shared with TypeScript
    and Go (specs/011-module-audit-api/contracts/backend-api.md), or the spool's own when it can't take the event."""

    def __init__(self, reason: str) -> None:
        super().__init__(f"the event was refused: {reason}")
        self.reason = reason


class ConsoleUnavailable(CorePlatformError):
    """The console couldn't be reached, or answered with a server error."""


class CredentialRefused(CorePlatformError):
    """The token exchange refused the credential: revoked, expired, unknown or not allowed (401, 403, 404)."""

    def __init__(self, status: int, code: str, message: str = "") -> None:
        super().__init__(f"the console refused the credential: {status} {code}{f' ({message})' if message else ''}")
        self.status = status
        self.code = code


class RateLimited(CorePlatformError):
    """The credential's request limit was reached (429). Try again after ``retry_after`` seconds."""

    def __init__(self, retry_after: float | None) -> None:
        wait = f"; retry after {retry_after:g} s" if retry_after is not None else ""
        super().__init__(f"the console's request limit for this credential was reached{wait}")
        self.retry_after = retry_after
