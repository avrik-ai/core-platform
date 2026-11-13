"""The shared fixtures are found in place, and a missing one fails rather than skips (task T012)."""

from __future__ import annotations

from pathlib import Path

import pytest

import fixtures


def test_every_shared_fixture_is_found() -> None:
    for path in (
        fixtures.TOKENS_DIR / "tokens.json",
        fixtures.TOKENS_DIR / "jwks-before.json",
        fixtures.TOKENS_DIR / "jwks-after.json",
        fixtures.AUTHZ_FIXTURES,
        fixtures.LICENSE_FIXTURES,
    ):
        assert fixtures.require(path).is_file()
    assert fixtures.load(fixtures.AUTHZ_FIXTURES)["scenarios"]


def test_a_missing_fixture_fails(tmp_path: Path) -> None:
    with pytest.raises(fixtures.MissingFixture):
        fixtures.require(fixtures.REPO / "go/nowhere/fixtures.json")
