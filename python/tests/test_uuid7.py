"""UUIDv7 record ids (task T010)."""

from __future__ import annotations

import re
import time
import uuid

from avrik_core_platform._uuid7 import uuid7

CONSOLE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")


def test_version_variant_and_the_consoles_pattern() -> None:
    for _ in range(1000):
        value = uuid7()
        assert CONSOLE.match(value), value
        parsed = uuid.UUID(value)
        assert parsed.version == 7
        assert parsed.variant == uuid.RFC_4122


def test_ordered_within_one_millisecond() -> None:
    now = time.time_ns()
    ids = [uuid7(now) for _ in range(10_000)]
    assert ids == sorted(ids)
    assert len(set(ids)) == len(ids)


def test_ordered_across_calls_and_time() -> None:
    ids = [uuid7() for _ in range(10_000)]
    assert ids == sorted(ids)


def test_embedded_time() -> None:
    before = time.time_ns() // 1_000_000
    value = uuid7()
    after = time.time_ns() // 1_000_000
    embedded = int(value.replace("-", "")[:12], 16)
    assert before - 1 <= embedded <= after + 1
