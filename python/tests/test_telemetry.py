"""OpenTelemetry metrics, and none without it (FR-034, SC-009, task T057)."""

from __future__ import annotations

import contextlib
import subprocess
import sys
import textwrap
import time
from pathlib import Path
from typing import Any

from opentelemetry import metrics, trace
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import InMemoryMetricReader
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from avrik_core_platform import _telemetry
from avrik_core_platform.authz import Authorizer, Resource
from fakes import APP, BASE, CREDENTIAL, FakeConsole, MemorySink, claims

READER = InMemoryMetricReader()
metrics.set_meter_provider(MeterProvider(metric_readers=[READER]))
SPANS = InMemorySpanExporter()
_tracing = TracerProvider()
_tracing.add_span_processor(SimpleSpanProcessor(SPANS))
trace.set_tracer_provider(_tracing)

RESOURCE = Resource("compliance::Policy", "p1", APP)


def points() -> dict[str, list[Any]]:
    data = READER.get_metrics_data()
    found: dict[str, list[Any]] = {}
    if data is None:
        return found
    for resource in data.resource_metrics:
        for scope in resource.scope_metrics:
            if scope.scope.name != _telemetry.METER:
                continue
            for metric in scope.metrics:
                found.setdefault(metric.name, []).extend(metric.data.data_points)
    return found


def test_metrics_are_on() -> None:
    assert _telemetry.enabled()


def test_decisions_and_their_duration() -> None:
    console = FakeConsole()
    with Authorizer(BASE, CREDENTIAL, audit=MemorySink(), http=console.http()) as a:
        a.check(claims(), "compliance:policy:read", RESOURCE)
        a.check(claims("0199d6a2-7a43-7c11-8f6e-4a9c2d1b5e99"), "compliance:policy:read", RESOURCE)
        a.check(claims(), "compliance:policy:delete", RESOURCE)  # undeclared: refused before Cedar
        found = points()
    results = {(p.attributes["result"], p.attributes["module"]): p.value for p in found[_telemetry.DECISIONS]}
    assert results[("allow", "compliance")] >= 1
    assert results[("deny", "compliance")] >= 1
    assert results[("not_found", "compliance")] >= 1
    assert sum(p.count for p in found[_telemetry.DURATION]) >= 3


def test_bundle_age_rises_and_refresh_failures_count() -> None:
    console = FakeConsole()
    a = Authorizer(BASE, CREDENTIAL, audit=MemorySink(), http=console.http())
    a.check(claims(), "compliance:policy:read", RESOURCE)
    start = a._bundles.clock()
    a._bundles.clock = lambda: start + 45
    ages = [p.value for p in points()[_telemetry.BUNDLE_AGE] if p.attributes["org"] == claims().org]
    assert max(ages) >= 45  # past refresh: an alert can fire before checks deny at 60 s
    before = sum(p.value for p in points().get(_telemetry.REFRESH_FAILURES, []))
    console.down = True
    a.check(claims(), "compliance:policy:read", RESOURCE)  # due: starts a background refresh, which fails
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if sum(p.value for p in points().get(_telemetry.REFRESH_FAILURES, [])) > before:
            break
        time.sleep(0.05)
    assert sum(p.value for p in points()[_telemetry.REFRESH_FAILURES]) > before
    a.close()


def test_spool_size_rises_while_the_console_is_down(tmp_path: Path) -> None:
    console = FakeConsole()
    console.decisions_down = True
    a = Authorizer(BASE, CREDENTIAL, spool_dir=str(tmp_path), http=console.http())

    def waiting() -> int:
        return max((p.value for p in points()[_telemetry.SPOOL_SIZE] if p.attributes["state"] == "waiting"), default=0)

    a.check(claims(), "compliance:policy:read", RESOURCE)
    first = waiting()
    for _ in range(10):
        a.check(claims(), "compliance:policy:read", RESOURCE)
    assert waiting() > first > 0
    assert a._spool is not None
    assert a._spool.sender is not None
    with contextlib.suppress(ConnectionError):
        a._spool.sender.flush(time.monotonic() + 5)
    a._spool.sender.stop.set()
    a._bundles.close()


def test_delivery_failures_count(tmp_path: Path) -> None:
    console = FakeConsole()
    console.decisions_down = True
    before = sum(p.value for p in points().get(_telemetry.DELIVERY_FAILURES, []))
    a = Authorizer(BASE, CREDENTIAL, spool_dir=str(tmp_path), http=console.http())
    a.check(claims(), "compliance:policy:read", RESOURCE)
    deadline = time.monotonic() + 10
    while (
        time.monotonic() < deadline and sum(p.value for p in points().get(_telemetry.DELIVERY_FAILURES, [])) <= before
    ):
        time.sleep(0.1)
    assert sum(p.value for p in points()[_telemetry.DELIVERY_FAILURES]) > before
    a.close(timeout=0.5)


def test_no_span_per_check() -> None:
    SPANS.clear()
    with Authorizer(BASE, CREDENTIAL, audit=MemorySink(), http=FakeConsole().http()) as a:
        for _ in range(5):
            a.check(claims(), "compliance:policy:read", RESOURCE)
    assert SPANS.get_finished_spans() == ()


def test_without_opentelemetry_checks_work_and_nothing_is_recorded() -> None:
    program = textwrap.dedent(
        f"""
        import sys
        sys.path.insert(0, {str(Path(__file__).parent)!r})
        class Block:
            def find_spec(self, name, path=None, target=None):
                if name == "opentelemetry" or name.startswith("opentelemetry."):
                    raise ImportError("No module named 'opentelemetry'")
        sys.meta_path.insert(0, Block())
        from fakes import APP, BASE, CREDENTIAL, FakeConsole, MemorySink, claims
        from avrik_core_platform import _telemetry
        from avrik_core_platform.authz import Authorizer, Resource
        with Authorizer(BASE, CREDENTIAL, audit=MemorySink(), http=FakeConsole().http()) as a:
            allowed = a.check(claims(), "compliance:policy:read", Resource("compliance::Policy", "p1", APP)).allowed
        print(_telemetry.enabled(), allowed, _telemetry._instruments == {{}})
        """
    )
    result = subprocess.run([sys.executable, "-c", program], capture_output=True, text=True, check=True)
    assert result.stdout.strip() == "False True True"
