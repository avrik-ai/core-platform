"""OpenTelemetry metrics, when ``opentelemetry-api`` is installed (FR-034, research R15). No spans.

The OpenTelemetry API is a no-op until the service configures an SDK, so recording costs nothing then. Without the
package, every call here does nothing. Instruments are made on first use, not at import.
"""

from __future__ import annotations

import os
import threading
from collections.abc import Callable, Iterable
from typing import Any

try:
    from opentelemetry import metrics as _metrics
except ImportError:  # the [otel] extra isn't installed
    _metrics = None

METER = "avrik_core_platform"
DECISIONS = "core_platform.authz.decisions"
DURATION = "core_platform.authz.decision.duration"
BUNDLE_AGE = "core_platform.authz.bundle.age"
SPOOL_SIZE = "core_platform.authz.spool.size"
REFRESH_FAILURES = "core_platform.authz.refresh.failures"
DELIVERY_FAILURES = "core_platform.authz.delivery.failures"

_lock = threading.Lock()
_instruments: dict[str, Any] = {}
# Observed values: bundle ages by org, and spool sizes by state, from every live authorizer.
_bundle_ages: dict[int, Callable[[], Iterable[tuple[str, float]]]] = {}
_spool_sizes: dict[int, Callable[[], tuple[int, int]]] = {}


def _after_fork() -> None:
    global _lock
    _lock = threading.Lock()


os.register_at_fork(after_in_child=_after_fork)


def enabled() -> bool:
    return _metrics is not None


def _instrument(name: str) -> Any:
    if _metrics is None:
        return None
    with _lock:
        found = _instruments.get(name)
        if found is not None:
            return found
        meter = _metrics.get_meter(METER)
        if name == DECISIONS:
            made: Any = meter.create_counter(DECISIONS, unit="{decision}", description="Authorization decisions")
        elif name == DURATION:
            made = meter.create_histogram(DURATION, unit="ms", description="Time to decide and record a check")
        elif name == REFRESH_FAILURES:
            made = meter.create_counter(REFRESH_FAILURES, unit="{failure}", description="Failed bundle refreshes")
        elif name == DELIVERY_FAILURES:
            made = meter.create_counter(DELIVERY_FAILURES, unit="{failure}", description="Failed record deliveries")
        elif name == BUNDLE_AGE:
            made = meter.create_observable_gauge(
                BUNDLE_AGE, callbacks=[_observe_ages], unit="s", description="Seconds since each org's last refresh"
            )
        elif name == SPOOL_SIZE:
            made = meter.create_observable_gauge(
                SPOOL_SIZE, callbacks=[_observe_spool], unit="By", description="Decision records waiting or set aside"
            )
        else:  # pragma: no cover - names are constants
            raise KeyError(name)
        _instruments[name] = made
        return made


def _observe_ages(_options: Any) -> Iterable[Any]:
    assert _metrics is not None
    with _lock:
        sources = list(_bundle_ages.values())
    for source in sources:
        for org, age in source():
            yield _metrics.Observation(age, {"org": org})


def _observe_spool(_options: Any) -> Iterable[Any]:
    assert _metrics is not None
    with _lock:
        sources = list(_spool_sizes.values())
    for source in sources:
        waiting, set_aside = source()
        yield _metrics.Observation(waiting, {"state": "waiting"})
        yield _metrics.Observation(set_aside, {"state": "set_aside"})


def decision(result: str, action: str, milliseconds: float) -> None:
    """``result`` is allow, deny or not_found; the attribute is the action's module."""
    counter = _instrument(DECISIONS)
    if counter is None:
        return
    module = action.split(":", 1)[0] if ":" in action else ""
    counter.add(1, {"result": result, "module": module})
    _instrument(DURATION).record(milliseconds)


def refresh_failed() -> None:
    counter = _instrument(REFRESH_FAILURES)
    if counter is not None:
        counter.add(1)


def delivery_failed() -> None:
    counter = _instrument(DELIVERY_FAILURES)
    if counter is not None:
        counter.add(1)


def watch_bundle_ages(owner: object, source: Callable[[], Iterable[tuple[str, float]]]) -> None:
    if _metrics is None:
        return
    with _lock:
        _bundle_ages[id(owner)] = source
    _instrument(BUNDLE_AGE)


def watch_spool(owner: object, source: Callable[[], tuple[int, int]]) -> None:
    if _metrics is None:
        return
    with _lock:
        _spool_sizes[id(owner)] = source
    _instrument(SPOOL_SIZE)


def unwatch(owner: object) -> None:
    with _lock:
        _bundle_ages.pop(id(owner), None)
        _spool_sizes.pop(id(owner), None)


def reset_for_tests() -> None:
    with _lock:
        _instruments.clear()
        _bundle_ages.clear()
        _spool_sizes.clear()
