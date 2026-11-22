"""Checks every installed distribution's license against the platform's allow-list (feature 010, FR-031, research R20).

The allow-list is ``scripts/license-allow-list.json``, the same list the npm check reads. Expressions are evaluated as
SPDX, so ``Apache-2.0 OR BSD-3-Clause`` passes and ``GPL-3.0-only`` doesn't. Anything else needs an entry in
``scripts/license-exceptions.json`` with its name, license and reason. A distribution with no license metadata is
refused unless an exception names it with the license ``UNKNOWN``.

Usage (in the environment to check): ``uv run python scripts/check_licenses.py``
"""

from __future__ import annotations

import json
import re
import sys
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from importlib.metadata import Distribution, distributions
from pathlib import Path
from typing import cast

ROOT = Path(__file__).resolve().parents[2]
PROJECT = "avrik-core-platform"
UNKNOWN = "UNKNOWN"

# Non-SPDX spellings in the `License` field, mapped to their SPDX id.
SPELLINGS: Mapping[str, str] = {
    "MIT License": "MIT",
    "Apache 2.0": "Apache-2.0",
    "Apache License 2.0": "Apache-2.0",
    "Apache Software License": "Apache-2.0",
    "BSD": "BSD-3-Clause",
    "BSD License": "BSD-3-Clause",
    "3-Clause BSD License": "BSD-3-Clause",
    "New BSD License": "BSD-3-Clause",
}

# Trove classifiers (after "License :: OSI Approved :: "), mapped to their SPDX id.
CLASSIFIERS: Mapping[str, str] = {
    "MIT License": "MIT",
    "Apache Software License": "Apache-2.0",
    "BSD License": "BSD-3-Clause",
    "ISC License (ISCL)": "ISC",
    "Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
    "Python Software Foundation License": "PSF-2.0",
    "The Unlicense (Unlicense)": "Unlicense",
}


@dataclass(frozen=True)
class Exception_:
    name: str
    license: str
    reason: str


@dataclass(frozen=True)
class Problem:
    name: str
    version: str
    license: str

    def __str__(self) -> str:
        if self.license == UNKNOWN:
            return (
                f"{self.name} {self.version}: no license metadata (add an exception with license UNKNOWN and a reason)"
            )
        return f'{self.name} {self.version}: "{self.license}" isn\'t allowed (scripts/license-allow-list.json)'


class SpdxError(ValueError):
    pass


_TOKEN = re.compile(r"\s*(\(|\)|[A-Za-z0-9.+:-]+)")


def _tokens(expression: str) -> list[str]:
    tokens: list[str] = []
    position = 0
    text = expression.strip()
    while position < len(text):
        match = _TOKEN.match(text, position)
        if match is None:
            raise SpdxError(f"can't read {expression!r}")
        tokens.append(match.group(1))
        position = match.end()
    return tokens


def satisfies(expression: str, allowed: Iterable[str]) -> bool:
    """Whether an SPDX expression is satisfied by the allowed ids: OR needs one side, AND needs both.

    ``X+`` and ``X WITH exception`` are judged by ``X``. Raises SpdxError for an expression that doesn't parse.
    """
    allowed_ids = {entry.lower() for entry in allowed}
    tokens = _tokens(expression)
    position = 0

    def peek() -> str | None:
        return tokens[position] if position < len(tokens) else None

    def take() -> str:
        nonlocal position
        if position >= len(tokens):
            raise SpdxError(f"{expression!r} ends early")
        token = tokens[position]
        position += 1
        return token

    def term() -> bool:
        token = take()
        if token == "(":
            value = either()
            if take() != ")":
                raise SpdxError(f"{expression!r} has an unclosed parenthesis")
            return value
        if token.upper() in {"AND", "OR", "WITH", ")"}:
            raise SpdxError(f"{expression!r} has {token} where a license belongs")
        license_id = token.removesuffix("+")
        nxt = peek()
        if nxt is not None and nxt.upper() == "WITH":
            take()
            take()  # the exception id; it doesn't change the verdict
        return license_id.lower() in allowed_ids

    def both() -> bool:
        value = term()
        while (nxt := peek()) is not None and nxt.upper() == "AND":
            take()
            right = term()
            value = value and right
        return value

    def either() -> bool:
        value = both()
        while (nxt := peek()) is not None and nxt.upper() == "OR":
            take()
            right = both()
            value = value or right
        return value

    result = either()
    if position != len(tokens):
        raise SpdxError(f"{expression!r} has extra text")
    return result


def license_of(metadata: Mapping[str, str] | Distribution) -> str:
    """A distribution's license: License-Expression, else a short License field, else its classifiers, else UNKNOWN."""
    meta = metadata.metadata if isinstance(metadata, Distribution) else metadata
    expression = (meta.get("License-Expression") or "").strip()
    if expression:
        return expression
    field = (meta.get("License") or "").strip()
    if field and "\n" not in field and len(field) <= 100 and field != UNKNOWN:
        return SPELLINGS.get(field, field)
    get_all = getattr(meta, "get_all", None)
    found: object = get_all("Classifier") if callable(get_all) else None
    classifiers = [str(c) for c in cast(Iterable[object], found)] if isinstance(found, list) else []
    ids = sorted(
        {
            CLASSIFIERS[c.removeprefix("License :: OSI Approved :: ")]
            for c in classifiers
            if c.startswith("License :: OSI Approved :: ")
            and c.removeprefix("License :: OSI Approved :: ") in CLASSIFIERS
        }
    )
    if ids:
        return " OR ".join(ids)
    return UNKNOWN


def license_allowed(name: str, license: str, allowed: Iterable[str], exceptions: Iterable[Exception_]) -> bool:
    normalized = _normalize(name)
    if any(_normalize(entry.name) == normalized and entry.license == license for entry in exceptions):
        return True
    if license == UNKNOWN:
        return False
    try:
        return satisfies(license, allowed)
    except SpdxError:
        return False


def _normalize(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def load_allowed(root: Path = ROOT) -> list[str]:
    data = json.loads((root / "scripts/license-allow-list.json").read_text())
    return list(data["allowed"])


def load_exceptions(root: Path = ROOT) -> list[Exception_]:
    data = json.loads((root / "scripts/license-exceptions.json").read_text())
    return [Exception_(entry["name"], entry["license"], entry["reason"]) for entry in data["exceptions"]]


def problems(
    installed: Iterable[Distribution], allowed: Iterable[str], exceptions: Iterable[Exception_]
) -> list[Problem]:
    allowed_list = list(allowed)
    exception_list = list(exceptions)
    found: list[Problem] = []
    for dist in installed:
        name = dist.metadata["Name"]
        # The package itself is under core-platform's own license (LICENSING.md); the allow-list is for dependencies.
        if _normalize(name) == _normalize(PROJECT):
            continue
        license = license_of(dist)
        if not license_allowed(name, license, allowed_list, exception_list):
            found.append(Problem(name, dist.version, license))
    return sorted(found, key=lambda problem: _normalize(problem.name))


def main() -> int:
    installed = list(distributions())
    found = problems(installed, load_allowed(), load_exceptions())
    if found:
        print("check_licenses:\n" + "\n".join(f"  {problem}" for problem in found), file=sys.stderr)
        return 1
    print(f"check_licenses: {len(installed)} distributions, every license allowed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
