"""Module events (feature 011): the checks made when an event is recorded, the details rules, and the spool line.

Ported from src/server/authz/events.ts (``eventProblem``) and src/server/audit/event-rules.ts (``checkDetails``): the
same checks in the same order, with the same reasons, held to the shared fixtures in go/authz/testdata/events.json
(tests/test_events_parity.py). The first problem found is the reason.

The canonical text of the details is TypeScript's ``canonicalJson``: compact, object keys in code-point order at every
level, strings escaped as ``JSON.stringify`` escapes them, numbers written as JavaScript writes them. Its UTF-8 length
is what the size limit counts. The spool line carries the same text with Go's HTML escaping on top, which is what
Go's ``json.Marshal`` writes for the same values.
"""

from __future__ import annotations

import base64
import binascii
import json
import math
import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any, Final, cast

from ._bundle import Snapshot
from ._records import go_json, rfc3339

MAX_DETAILS_BYTES: Final = 16_384
MAX_DETAILS_DEPTH: Final = 5
MAX_FIELD_NAME: Final = 100

KIND: Final = "module_event"


class _Omitted:
    """Details that weren't given, which are ``{}`` (TypeScript's ``undefined``)."""

    def __repr__(self) -> str:
        return "OMITTED"


OMITTED: Final = _Omitted()


@dataclass(frozen=True)
class EventResource:
    """What a module event is about. ``app_id`` is required for App-scoped types; omit it for org-level ones."""

    type: str
    id: str
    app_id: str | None = None


@dataclass(frozen=True)
class CheckedEvent:
    """An event that passed every check, as it will be recorded."""

    module: str
    org: str
    app_id: str | None
    canonical: str
    """The details' canonical text, whose UTF-8 length the size limit counts."""


# Field names and values (research R5).

_SENSITIVE_ANYWHERE: Final = frozenset({"secret", "secrets", "password", "passwords", "passwd", "hash", "credential"})
_SENSITIVE_LAST: Final = frozenset({"key", "keys", "token", "tokens", "credentials"})
_CAMEL = re.compile(r"([a-z0-9])([A-Z])")
_WORD_BREAK = re.compile(r"[^a-z0-9]+")


def sensitive_name(name: str) -> bool:
    """Whether a field's name says it holds key material: ``secret``, ``apiKey``, ``token_hash``, ``emailKey``..."""
    words = [word for word in _WORD_BREAK.split(_CAMEL.sub(r"\1 \2", name).lower()) if word]
    if not words:
        return False
    return any(word in _SENSITIVE_ANYWHERE for word in words) or words[-1] in _SENSITIVE_LAST


# JavaScript's `$` without the m flag is the end of the text; Python's `$` also matches before a final newline.
_PLATFORM_CREDENTIAL = re.compile(r"(?:^|[^A-Za-z0-9_])(?:acp|acb|scim)_[a-z0-9]{8}_[A-Za-z0-9]{32}(?:\Z|[^A-Za-z0-9])")
_PRIVATE_KEY = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")
_TOKEN_SHAPE = re.compile(r"(^|[^A-Za-z0-9_.-])([A-Za-z0-9_-]{4,})\.([A-Za-z0-9_-]{4,})\.([A-Za-z0-9_-]*)")


def _no_constants(name: str) -> object:
    raise ValueError(f"{name} isn't JSON")  # JSON.parse refuses NaN and Infinity; json.loads would take them


def _is_token_header(segment: str) -> bool:
    if len(segment) % 4 == 1:
        return False
    try:
        raw = base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4))
        header = json.loads(raw.decode("utf-8", errors="replace"), parse_constant=_no_constants)
    except (ValueError, binascii.Error, RecursionError):
        return False
    return isinstance(header, dict) and isinstance(cast(dict[str, object], header).get("alg"), str)


def looks_like_credential(value: str) -> bool:
    """Whether a string holds a platform credential, a signed token or a private key block."""
    if _PLATFORM_CREDENTIAL.search(value) or _PRIVATE_KEY.search(value):
        return True
    return any(_is_token_header(match.group(2)) for match in _TOKEN_SHAPE.finditer(value))


# The canonical text.


def _js_number(value: float) -> str:
    """A finite float as JavaScript's ``Number.prototype.toString`` writes it, which for float64 is also Go's
    ``encoding/json``: ``1.0`` is ``1``, ``1e-7`` is ``1e-7`` and ``1e21`` is ``1e+21``."""
    if value == 0:
        return "0"  # -0 too, as JSON.stringify writes it
    sign, digit_tuple, exponent = Decimal(repr(value)).as_tuple()  # repr: the shortest digits that round-trip
    digits = "".join(map(str, digit_tuple)).rstrip("0")
    exponent = cast(int, exponent) + len(digit_tuple) - len(digits)
    k = len(digits)
    n = exponent + k  # value = 0.digits × 10^n
    if k <= n <= 21:
        text = digits + "0" * (n - k)
    elif 0 < n <= 21:
        text = f"{digits[:n]}.{digits[n:]}"
    elif -6 < n <= 0:
        text = "0." + "0" * -n + digits
    else:
        power = n - 1
        mantissa = digits if k == 1 else f"{digits[0]}.{digits[1:]}"
        text = f"{mantissa}e{'+' if power >= 0 else '-'}{abs(power)}"
    return f"-{text}" if sign else text


def _quote(text: str) -> str | None:
    """A JSON string as ``JSON.stringify`` writes it, or None for a string that isn't Unicode text (lone surrogates)."""
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return None
    return json.dumps(text, ensure_ascii=False)


_TEXT, _VALUE, _LEAVE = 0, 1, 2


def canonical_json(value: object) -> tuple[str, int] | None:
    """The canonical text of a JSON value and its depth (objects and arrays count, the top one is 1), or None when
    something in it isn't a JSON value. Iterative, so deep or cyclic input can't exhaust the stack."""
    out: list[str] = []
    depth = 0
    on_path: set[int] = set()  # containers being written, to refuse cycles
    work: list[tuple[int, object, int]] = [(_VALUE, value, 1)]
    while work:
        kind, item, level = work.pop()
        if kind == _TEXT:
            out.append(cast(str, item))
            continue
        if kind == _LEAVE:
            on_path.discard(cast(int, item))
            continue
        if item is None:
            out.append("null")
        elif item is True:
            out.append("true")
        elif item is False:
            out.append("false")
        elif isinstance(item, str):
            quoted = _quote(item)
            if quoted is None:
                return None
            out.append(quoted)
        elif isinstance(item, int):
            try:
                out.append(str(item))
            except ValueError:  # more digits than Python writes; no JSON number in JavaScript or Go either
                return None
        elif isinstance(item, float):
            if not math.isfinite(item):
                return None
            out.append(_js_number(item))
        elif isinstance(item, Mapping):
            entries = cast(Mapping[object, object], item)
            if id(entries) in on_path:
                return None
            names: list[str] = []
            for name in entries:
                if not isinstance(name, str):
                    return None
                names.append(name)
            names.sort()  # code-point order
            quoted_names: list[str] = []
            for name in names:
                quoted = _quote(name)
                if quoted is None:
                    return None
                quoted_names.append(quoted)
            depth = max(depth, level)
            on_path.add(id(entries))
            out.append("{")
            work.append((_LEAVE, id(entries), 0))
            work.append((_TEXT, "}", 0))
            for index in range(len(names) - 1, -1, -1):
                work.append((_VALUE, entries[names[index]], level + 1))
                work.append((_TEXT, f"{',' if index else ''}{quoted_names[index]}:", 0))
        elif isinstance(item, list | tuple):
            items = cast(list[object] | tuple[object, ...], item)
            if id(items) in on_path:
                return None
            depth = max(depth, level)
            on_path.add(id(items))
            out.append("[")
            work.append((_LEAVE, id(items), 0))
            work.append((_TEXT, "]", 0))
            for index in range(len(items) - 1, -1, -1):
                work.append((_VALUE, items[index], level + 1))
                if index:
                    work.append((_TEXT, ",", 0))
        else:
            return None  # sets, bytes, dates, objects: not JSON values
    return "".join(out), depth


def _walk(value: object, path: str) -> str | None:
    """Names and string values, keys in sorted order; ``value`` is JSON at most 5 levels deep."""
    if isinstance(value, str):
        return f"{path}: the value looks like a credential" if looks_like_credential(value) else None
    if isinstance(value, list | tuple):
        for index, item in enumerate(cast(list[object] | tuple[object, ...], value)):
            problem = _walk(item, f"{path}[{index}]")
            if problem:
                return problem
        return None
    if isinstance(value, Mapping):
        entries = cast(Mapping[str, object], value)
        for name in sorted(entries):
            inner = f"{path}.{name}"
            if not 1 <= len(name) <= MAX_FIELD_NAME:
                return f"{inner}: names must be 1 to {MAX_FIELD_NAME} characters"
            if sensitive_name(name):
                return f"{inner}: the name looks like a secret"
            problem = _walk(entries[name], inner)
            if problem:
                return problem
    return None


def details_problem(details: object = OMITTED) -> tuple[str, None] | tuple[None, str]:
    """``(reason, None)`` for details that can't be recorded, or ``(None, canonical text)``. Omitted details are
    ``{}``."""
    if details is OMITTED:
        return None, "{}"
    if not isinstance(details, Mapping):
        return "details must be an object", None
    canonical = canonical_json(details)
    if canonical is None:
        return "details must hold only JSON values", None
    text, depth = canonical
    if len(text.encode("utf-8")) > MAX_DETAILS_BYTES:
        return f"details are larger than {MAX_DETAILS_BYTES} bytes", None
    if depth > MAX_DETAILS_DEPTH:
        return f"details are nested more than {MAX_DETAILS_DEPTH} levels", None
    problem = _walk(details, "details")
    if problem:
        return problem, None
    return None, text


# The checks (src/server/authz/events.ts, eventProblem). Backends have no request App and no bound module.


def event_org(caller_org: str | None, org: str | None) -> tuple[str, None] | tuple[None, str]:
    """``(reason, None)``, or ``(None, the event's org)``. ``caller_org`` is None when there's no caller."""
    if caller_org is None and not org:
        return "an org is required without a caller", None
    if caller_org is not None and org and org != caller_org:
        return "the caller is in another org", None
    return None, cast(str, org or caller_org)


def event_problem(
    snapshot: Snapshot,
    *,
    caller_org: str | None,
    credential_app: str | None,
    org: str | None,
    app: str | None,
    action: str,
    resource: EventResource | None,
    details: object = OMITTED,
) -> str | CheckedEvent:
    """The first reason the event can't be recorded, or the event as it will be recorded. The order is the
    contract's."""
    reason, event_org_id = event_org(caller_org, org)
    if reason is not None:
        return reason
    resource_types = snapshot.events.get(action)
    if resource_types is None:
        return f"{action} isn't a declared event"
    module = action.split(":", 1)[0]

    if resource is None and resource_types:
        return f"{action} needs a resource"
    if resource is not None and resource.type not in resource_types:
        return f"{resource.type} isn't a resource type of {action}"
    if resource is not None and not resource.app_id and snapshot.resource_types.get(resource.type) != "org-or-app":
        return f"{resource.type} needs an App"

    app = app or None
    if resource is not None:
        app_id = resource.app_id or None
        if app is not None and app != app_id:
            return "the resource is in another App"
    else:
        app_id = app
    if app_id is not None and (app_id not in snapshot.apps or app_id in snapshot.disabled_apps):
        return "the App isn't in the org"
    if credential_app and app_id != credential_app:
        return "the credential is limited to another App"
    # Org-level events have no App to turn a module on in. Paid-module gates aren't consulted (FR-011).
    if app_id is not None and module not in snapshot.app_modules.get(app_id, frozenset()):
        return "the module is off in the App"

    problem, canonical = details_problem(details)
    if problem is not None:
        return problem
    assert canonical is not None
    assert event_org_id is not None
    return CheckedEvent(module=module, org=event_org_id, app_id=app_id, canonical=canonical)


# The spool line (contracts/backend-api.md, "Spool line").

_GO_ESCAPES = {"<": "\\u003c", ">": "\\u003e", "&": "\\u0026", " ": "\\u2028", " ": "\\u2029"}
_GO_ESCAPE_PATTERN = re.compile("[<>&  ]")


def _text(value: str) -> str:
    """Text for the line: a lone surrogate becomes U+FFFD, as Go writes invalid UTF-8."""
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        return "".join("�" if 0xD800 <= ord(char) <= 0xDFFF else char for char in value)
    return value


def event_line(
    *,
    event_id: str,
    event: CheckedEvent,
    at: datetime,
    principal: tuple[str, str] | None,
    action: str,
    resource: EventResource | None,
) -> bytes:
    """The spool line with its newline: the bytes Go's ``json.Marshal`` writes for the same event."""
    head: dict[str, Any] = {"kind": KIND, "id": event_id, "org": event.org}
    if event.app_id:
        head["app"] = event.app_id
    head["at"] = rfc3339(at)
    if principal is not None:
        head["principal"] = {"type": principal[0], "id": principal[1]}
    head["action"] = action
    if resource is not None:
        head["resource"] = {"type": resource.type, **({"id": _text(resource.id)} if resource.id else {})}
    # The canonical text holds <, >, & and U+2028/9 only inside strings, so escaping them there is Go's escaping.
    details = _GO_ESCAPE_PATTERN.sub(lambda match: _GO_ESCAPES[match.group(0)], event.canonical)
    return f'{go_json(head)[:-1]},"details":{details}}}\n'.encode()
