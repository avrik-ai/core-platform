"""Where the shared fixtures are: read in place from go/, never copied (research R16, FR-028)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[2]
TOKENS_DIR = REPO / "go/auth/testdata"
AUTHZ_FIXTURES = REPO / "go/authz/testdata/fixtures.json"
LICENSE_FIXTURES = REPO / "go/licensing/testdata/fixtures.json"
TRUST_FIXTURES = REPO / "go/trust/testdata/published.json"
WRAPPED_FIXTURES = REPO / "go/trust/testdata/wrapped.json"
DATA = Path(__file__).resolve().parent / "data"


class MissingFixture(AssertionError):
    pass


def require(path: Path) -> Path:
    """The fixture's path. A missing fixture fails the test; it never skips."""
    if not path.exists():
        raise MissingFixture(f"the shared fixture {path.relative_to(REPO)} is missing; parity can't be checked")
    return path


def load(path: Path) -> Any:
    return json.loads(require(path).read_text())
