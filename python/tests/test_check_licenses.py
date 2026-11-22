"""The Python license check (feature 010, FR-031, task T005)."""

from __future__ import annotations

import importlib.util
import sys
from email.message import Message
from pathlib import Path
from types import ModuleType

import pytest

ALLOWED = ["MIT", "Apache-2.0", "BSD-3-Clause"]


def _load() -> ModuleType:
    path = Path(__file__).resolve().parents[1] / "scripts/check_licenses.py"
    spec = importlib.util.spec_from_file_location("check_licenses", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["check_licenses"] = module
    spec.loader.exec_module(module)
    return module


check = _load()


def _meta(**fields: str | list[str]) -> Message:
    message = Message()
    for key, value in fields.items():
        for item in value if isinstance(value, list) else [value]:
            message[key.replace("_", "-")] = item
    return message


@pytest.mark.parametrize(
    ("expression", "expected"),
    [
        ("MIT", True),
        ("GPL-3.0-only", False),
        ("Apache-2.0 OR BSD-3-Clause", True),
        ("GPL-3.0-only OR MIT", True),
        ("MIT AND GPL-3.0-only", False),
        ("MIT AND Apache-2.0", True),
        ("(GPL-2.0-only OR MIT) AND Apache-2.0", True),
        ("GPL-2.0-only OR MIT AND GPL-3.0-only", False),
        ("Apache-2.0 WITH LLVM-exception", True),
        ("mit", True),
    ],
)
def test_spdx_expressions(expression: str, expected: bool) -> None:
    assert check.satisfies(expression, ALLOWED) is expected


@pytest.mark.parametrize("expression", ["", "MIT OR", "(MIT", "MIT)", "AND MIT", "MIT MIT"])
def test_unreadable_expressions_are_refused(expression: str) -> None:
    with pytest.raises(check.SpdxError):
        check.satisfies(expression, ALLOWED)
    assert not check.license_allowed("x", expression or "()", ALLOWED, [])


def test_license_metadata_in_order() -> None:
    assert check.license_of(_meta(License_Expression="MIT", License="GPL")) == "MIT"
    assert check.license_of(_meta(License="BSD")) == "BSD-3-Clause"
    assert check.license_of(_meta(Classifier=["License :: OSI Approved :: MIT License"])) == "MIT"
    assert check.license_of(_meta(License="a\nlong license text")) == check.UNKNOWN
    assert check.license_of(_meta()) == check.UNKNOWN


def test_exceptions_and_missing_licenses() -> None:
    exceptions = [
        check.Exception_("Some_Package", "UNKNOWN", "reviewed"),
        check.Exception_("lgpl-thing", "LGPL-3.0", "r"),
    ]
    assert check.license_allowed("some-package", check.UNKNOWN, ALLOWED, exceptions)
    assert not check.license_allowed("other", check.UNKNOWN, ALLOWED, exceptions)
    assert check.license_allowed("lgpl_thing", "LGPL-3.0", ALLOWED, exceptions)
    assert not check.license_allowed("lgpl_thing", "GPL-3.0", ALLOWED, exceptions)


def test_this_environment_passes() -> None:
    from importlib.metadata import distributions

    found = check.problems(distributions(), check.load_allowed(), check.load_exceptions())
    assert found == [], [str(problem) for problem in found]


def test_the_package_itself_is_not_checked() -> None:
    from importlib.metadata import Distribution

    class Dist(Distribution):
        def __init__(self, name: str, license: str) -> None:
            self._text = f"Metadata-Version: 2.4\nName: {name}\nVersion: 1.0.0\nLicense-Expression: {license}\n"

        def read_text(self, filename: str) -> str | None:
            return self._text if filename in ("METADATA", "PKG-INFO") else None

        def locate_file(self, path: object) -> Path:
            raise NotImplementedError

    found = check.problems([Dist("avrik_core_platform", "BUSL-1.1"), Dist("other", "BUSL-1.1")], ALLOWED, [])
    assert [problem.name for problem in found] == ["other"]
