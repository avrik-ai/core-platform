"""What a check is about, and what it answers (data-model.md)."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Literal


def _empty() -> Mapping[str, str]:
    return {}


@dataclass(frozen=True)
class Resource:
    """What a check is about.

    ``type`` is ``"<module>::<Type>"``, such as ``"compliance::Policy"``, or ``platform::App`` and ``platform::Org``.
    ``app_id`` is required for App-scoped types; for ``platform::App`` it defaults to ``id``, and for
    ``platform::Org`` the id is the org's own.
    """

    type: str
    id: str = ""
    app_id: str | None = None
    attributes: Mapping[str, str] = field(default_factory=_empty)
    tags: Mapping[str, str] = field(default_factory=_empty)
    created_by: str | None = None


@dataclass(frozen=True)
class Reason:
    """What decided: a role's permission set rule, a guardrail, or a system policy."""

    kind: Literal["rule", "guardrail", "system"] | str
    role: str = ""
    permission_set: str = ""
    rule: str = ""


@dataclass(frozen=True)
class Decision:
    """A check's answer. A denial or a failure is ``allowed=False``, never an exception.

    ``refusal`` is the gate's or input check's reason when the check was refused before Cedar, such as
    ``module-read-only``. ``error`` says why the check failed closed: no bundle, a stale bundle, a record that couldn't
    be written, or an evaluation error.
    """

    allowed: bool
    policies: tuple[str, ...] = ()
    reasons: tuple[Reason, ...] = ()
    refusal: str | None = None
    error: str | None = None

    @staticmethod
    def failed(error: str) -> Decision:
        return Decision(allowed=False, error=error)
