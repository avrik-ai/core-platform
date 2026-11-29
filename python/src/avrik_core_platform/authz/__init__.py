"""Make the console's authorization decisions locally, and record every one (FR-008 to FR-021, contracts/python-api.md).

    authorizer = Authorizer(base_url="https://console.example.com", credential=os.environ["CORE_PLATFORM_BACKEND_KEY"],
                            spool_dir="/var/lib/compliance/authz-spool")
    policy = Resource(type="compliance::Policy", id=pid, app_id=app)
    decision = authorizer.check(claims, "compliance:policy:update", policy)
    if not decision.allowed:
        ...  # answer 404, the same as a missing resource

Decisions come from each org's bundle, fetched with a backend credential and refreshed in the background; the console
isn't called per check. Every failure denies. Every decision is durably recorded before the check returns, and
delivered to the console's audit log in the background.

Modules record what they did as module events (feature 011), checked against the same bundle and spooled the same way:

    event_id = authorizer.record_event(claims, "insights:query:run",
                                       resource=EventResource("insights::DataSource", "ds1", app_id=app),
                                       details={"rows": 120})
"""

from __future__ import annotations

import asyncio
import concurrent.futures
import logging
import tempfile
import threading
import time
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from types import TracebackType
from typing import Protocol, Self, cast, runtime_checkable

import httpx

from .. import _background, _http, _telemetry
from .._uuid7 import uuid7
from ..auth import Claims
from ..errors import EventRefused, NotAllowed
from ._bundle import Snapshot
from ._bundles import Bundles, Unusable
from ._decide import Decided, decide
from ._engine import Outcome
from ._events import OMITTED, CheckedEvent, EventResource, event_line, event_org, event_problem
from ._loader import Holding, LoadInput, Located, Principal
from ._records import _UUID, DecisionItem, DecisionRecord
from ._sender import Sender, post_decisions, post_events
from ._source import DatabaseSource
from ._spool import DEFAULT_MAX, SpoolError, SpoolFile
from .types import Decision, Reason, Resource

__all__ = [
    "AuditSink",
    "Authorizer",
    "DatabaseSource",
    "Decision",
    "DecisionItem",
    "DecisionRecord",
    "EventRefused",
    "EventResource",
    "EventSink",
    "Reason",
    "Resource",
    "not_found_body",
    "unauthenticated_body",
]

logger = logging.getLogger("avrik_core_platform")

MAX_FRESHNESS = 60.0
BATCH = 200
RECORD_TIMEOUT = 30.0
NO_EVENT_SINK = "the audit sink doesn't accept events"
ORG_UNAVAILABLE = "the org isn't available"


def not_found_body() -> dict[str, str]:
    """The body a denial answers with: the same as for a resource that doesn't exist (constitution Principle II)."""
    return {"error": "not_found", "message": "Not found."}


def unauthenticated_body() -> dict[str, str]:
    """The body an unauthenticated request answers with, as the console's APIs answer it."""
    return {"error": "unauthenticated", "message": "Sign in, or send a valid API key or token."}


@runtime_checkable
class AuditSink(Protocol):
    """A durable store for decision records, in place of the spool (FR-021).

    ``record`` must make the record durable before returning, and raise when it can't: the check then denies.

    A sink that also takes module events (feature 011) has the optional ``record_event(line: bytes)`` of
    ``EventSink``; without it, ``record_event`` refuses with "the audit sink doesn't accept events". It isn't part of
    this protocol, so sinks written before events keep type-checking.
    """

    def record(self, record: DecisionRecord) -> None: ...

    def close(self, timeout: float) -> None: ...


@runtime_checkable
class EventSink(Protocol):
    """The optional part of an ``AuditSink`` that takes module events.

    ``line`` is the spool line, ending in its newline: JSON with ``"kind":"module_event"`` and the fields of
    ``POST /authz/events``. ``record_event`` must make it durable before returning, and raise when it can't.
    """

    def record_event(self, line: bytes) -> None: ...


class _Spool:
    """The default sink: this process's spool file and sender, started on first use in each process."""

    def __init__(
        self, directory: str, max_bytes: int, send: object, every: float = 2.0, send_events: object = None
    ) -> None:
        self._directory = directory
        self._max = max_bytes
        self._send = send
        self._send_events = send_events
        self._every = every
        self._lock = threading.Lock()
        self._generation = -1
        self.file: SpoolFile | None = None
        self.sender: Sender | None = None
        self._closed = False
        _background.reset_after_fork(self)

    def _after_fork(self) -> None:
        """The parent's file stays the parent's: close the inherited descriptor without unlocking, and start a new
        file on first use."""
        self._lock = threading.Lock()
        if self.file is not None:
            self.file.abandon_inherited()
        self.file = None
        self.sender = None
        self._generation = -1

    def current(self) -> SpoolFile:
        generation = _background.generation()
        file = self.file
        if file is not None and self._generation == generation:
            return file
        with self._lock:
            if self.file is None or self._generation != generation:
                if self.file is not None:
                    self.file.abandon_inherited()  # the parent's, inherited across a fork
                self._generation = generation
                # Closed at this process's exit, in a forked worker as in the process that made it.
                _background.register_close(self)
                self.file = SpoolFile(self._directory, self._max)
                self.sender = (
                    Sender(self.file, self._send, self._every, self._send_events)  # pyright: ignore[reportArgumentType]
                    if self.file.failed is None
                    else None
                )
                _telemetry.watch_spool(self, self.sizes)
            return self.file

    def submit(self, record: DecisionRecord) -> concurrent.futures.Future[None]:
        if self._closed:
            failed: concurrent.futures.Future[None] = concurrent.futures.Future()
            failed.set_exception(SpoolError("the decision spool is closed"))
            return failed
        return self.current().submit(record)

    def record(self, record: DecisionRecord) -> None:
        self.submit(record).result(timeout=RECORD_TIMEOUT)

    def submit_line(self, line: bytes) -> concurrent.futures.Future[None]:
        if self._closed:
            failed: concurrent.futures.Future[None] = concurrent.futures.Future()
            failed.set_exception(SpoolError("the decision spool is closed"))
            return failed
        return self.current().submit_line(line)

    def record_event(self, line: bytes) -> None:
        self.submit_line(line).result(timeout=RECORD_TIMEOUT)

    def sizes(self) -> tuple[int, int]:
        file = self.file
        return file.sizes() if file is not None else (0, 0)

    def close(self, timeout: float = 5.0) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            file, sender = self.file, self.sender
            if file is None or self._generation != _background.generation():
                return
        _telemetry.unwatch(self)
        file.stop_committer()
        if sender is not None:
            sender.close(timeout)
        file.release()


class Authorizer:
    """Decides checks with the console's policies, without calling the console per check."""

    def __init__(
        self,
        base_url: str = "",
        credential: str = "",
        spool_dir: str | None = None,
        spool_max: int = DEFAULT_MAX,
        refresh: float = 30.0,
        max_stale: float = 60.0,
        wait: float = 5.0,
        audit: AuditSink | None = None,
        http: httpx.Client | None = None,
        source: DatabaseSource | None = None,
    ) -> None:
        """``source`` reads the console's database, so the backend needs no path to the console (docs/python.md,
        "Backends and the database"). ``base_url`` and ``credential`` are for the HTTP path that predates it.

        ``max_stale`` bounds how old a bundle may be when refreshes fail over HTTP. With a ``source``, a refresh
        succeeds while the last manifest it read hasn't expired, so the bound there is the manifest's lifetime (five
        minutes by default, ``trust.publishExpirySeconds`` on the console), and a process that has just started
        accepts a manifest up to that old."""
        if source is None and not credential.startswith("acb_"):
            raise ValueError(
                "a source (DatabaseSource), or a backend credential (acb_…) for the HTTP path, is required"
            )
        if refresh <= 0 or max_stale <= 0 or refresh > MAX_FRESHNESS or max_stale > MAX_FRESHNESS:
            raise ValueError(
                "refresh and max_stale must be positive and at most 60 seconds, so changes apply within a minute"
            )
        if wait < 0:
            raise ValueError("wait can't be negative")
        if spool_max <= 0:
            raise ValueError("spool_max must be positive")
        self.base_url = _http.base_url(base_url) if base_url else ""
        self._credential = credential
        self._source = source
        self._owns_http = http is None
        self._http: _http.HttpClient = http or _http.ProcessClient()
        self._wait = wait
        self._bundles = Bundles(self.base_url, credential, self._http, refresh, max_stale, source=source)
        self._spool: _Spool | None = None
        self._sink: AuditSink
        if audit is None:
            self._spool = _Spool(
                spool_dir or tempfile.gettempdir(),
                spool_max,
                source.send_decisions if source else post_decisions(self._http, self.base_url, credential),
                send_events=source.send_events if source else post_events(self._http, self.base_url, credential),
            )
            self._sink = self._spool
        else:
            self._sink = audit
        self._wall = lambda: datetime.now(UTC)
        self._closed = False
        self._throttle: dict[str, float] = {}
        _telemetry.watch_bundle_ages(self, self._bundles.ages)
        _background.register_close(self)

    def __repr__(self) -> str:
        if self._source is not None:
            return f"Authorizer(source={self._source!r})"
        return f"Authorizer(base_url={self.base_url!r}, credential={_http.redact(self._credential)!r})"

    # Checks.

    def check(self, caller: Claims, action: str, resource: Resource) -> Decision:
        """Decides one check and records it. Never raises for a denial or a failure: ``allowed`` is False."""
        start = time.perf_counter()
        if self._spool is not None:
            self._spool.current()  # start this process's spool and sender, so leftovers are delivered
        if not _has_org(caller):
            return self._failed(action, "no verified caller", start)
        try:
            snapshot = self._bundles.snapshot(caller.org, self._wait)
        except Unusable as unusable:
            return self._failed(action, str(unusable), start)
        decision, records = self._single(snapshot, caller, action, resource)
        failure = self._store(records)
        if failure is not None:
            return self._failed(action, failure, start)
        return self._finish(action, decision, start)

    async def check_async(self, caller: Claims, action: str, resource: Resource) -> Decision:
        """``check`` for async code: waiting for a bundle or a record write never blocks the event loop."""
        start = time.perf_counter()
        if self._spool is not None:
            self._spool.current()
        if not _has_org(caller):
            return self._failed(action, "no verified caller", start)
        try:
            snapshot = await self._bundles.snapshot_async(caller.org, self._wait)
        except Unusable as unusable:
            return self._failed(action, str(unusable), start)
        decision, records = self._single(snapshot, caller, action, resource)
        failure = await self._store_async(records)
        if failure is not None:
            return self._failed(action, failure, start)
        return self._finish(action, decision, start)

    def require(self, caller: Claims, action: str, resource: Resource) -> Decision:
        """``check``, raising ``NotAllowed`` unless allowed, for code that answers 404 by exception."""
        decision = self.check(caller, action, resource)
        if not decision.allowed:
            raise NotAllowed(decision)
        return decision

    async def require_async(self, caller: Claims, action: str, resource: Resource) -> Decision:
        decision = await self.check_async(caller, action, resource)
        if not decision.allowed:
            raise NotAllowed(decision)
        return decision

    def filter(self, caller: Claims, action: str, resources: Sequence[Resource]) -> list[bool]:
        """Decides each resource; one record per resource type for every 200 resources, as the console records."""
        start = time.perf_counter()
        if self._spool is not None:
            self._spool.current()
        if not _has_org(caller):
            self._failed(action, "no verified caller", start)
            return [False] * len(resources)
        try:
            snapshot = self._bundles.snapshot(caller.org, self._wait)
        except Unusable as unusable:
            self._failed(action, str(unusable), start)
            return [False] * len(resources)
        allowed: list[bool] = []
        for begin in range(0, len(resources), BATCH):
            chunk, records = self._batch(snapshot, caller, action, resources[begin : begin + BATCH])
            failure = self._store(records)
            if failure is not None:
                self._failed(action, failure, start)
                return [False] * len(resources)
            allowed.extend(chunk)
        self._count(action, allowed, start)
        return allowed

    async def filter_async(self, caller: Claims, action: str, resources: Sequence[Resource]) -> list[bool]:
        start = time.perf_counter()
        if self._spool is not None:
            self._spool.current()
        if not _has_org(caller):
            self._failed(action, "no verified caller", start)
            return [False] * len(resources)
        try:
            snapshot = await self._bundles.snapshot_async(caller.org, self._wait)
        except Unusable as unusable:
            self._failed(action, str(unusable), start)
            return [False] * len(resources)
        allowed: list[bool] = []
        for begin in range(0, len(resources), BATCH):
            chunk, records = self._batch(snapshot, caller, action, resources[begin : begin + BATCH])
            failure = await self._store_async(records)
            if failure is not None:
                self._failed(action, failure, start)
                return [False] * len(resources)
            allowed.extend(chunk)
        self._count(action, allowed, start)
        return allowed

    def license_keys(self, org_id: str) -> list[str]:
        """The license keys covering the org, from its bundle (feature 009), for ``licensing.verify``."""
        try:
            return list(self._bundles.snapshot(org_id, self._wait).license_keys)
        except Unusable as unusable:
            raise LookupError(str(unusable)) from None

    async def license_keys_async(self, org_id: str) -> list[str]:
        try:
            return list((await self._bundles.snapshot_async(org_id, self._wait)).license_keys)
        except Unusable as unusable:
            raise LookupError(str(unusable)) from None

    # Module events (feature 011, contracts/backend-api.md).

    def record_event(
        self,
        caller: Claims | None,
        action: str,
        *,
        resource: EventResource | None = None,
        details: Mapping[str, object] | None = None,
        org: str | None = None,
        app: str | None = None,
    ) -> str:
        """Records a module event, and returns its id once it's durable. Raises ``EventRefused`` with the reason.

        ``caller`` is who acted, or None when the backend acted on its own; then ``org`` is required. With a caller,
        ``org`` defaults to the caller's and must be it. ``app`` places an event about no resource in an App; with a
        resource, the event's App is the resource's. The checks are the console's, against the org's bundle, and a
        backend without a fresh enough one refuses.
        """
        sink = self._event_sink()
        event_org_id = self._event_org(caller, org)
        try:
            snapshot = self._bundles.snapshot(event_org_id, self._wait)
        except Unusable:
            raise EventRefused(ORG_UNAVAILABLE) from None
        event_id, line = self._event(snapshot, caller, action, resource, details, org, app)
        if self._spool is not None:
            try:
                self._spool.submit_line(line).result(timeout=RECORD_TIMEOUT)
            except SpoolError as error:
                raise EventRefused(str(error)) from None
            except concurrent.futures.TimeoutError:
                raise EventRefused(f"the event couldn't be written within {RECORD_TIMEOUT:g} s") from None
        else:
            assert sink is not None
            sink.record_event(line)
        return event_id

    async def record_event_async(
        self,
        caller: Claims | None,
        action: str,
        *,
        resource: EventResource | None = None,
        details: Mapping[str, object] | None = None,
        org: str | None = None,
        app: str | None = None,
    ) -> str:
        """``record_event`` for async code: waiting for a bundle or the write never blocks the event loop."""
        sink = self._event_sink()
        event_org_id = self._event_org(caller, org)
        try:
            snapshot = await self._bundles.snapshot_async(event_org_id, self._wait)
        except Unusable:
            raise EventRefused(ORG_UNAVAILABLE) from None
        event_id, line = self._event(snapshot, caller, action, resource, details, org, app)
        if self._spool is not None:
            try:
                await asyncio.wait_for(_background.await_future(self._spool.submit_line(line)), RECORD_TIMEOUT)
            except SpoolError as error:
                raise EventRefused(str(error)) from None
            except TimeoutError:
                raise EventRefused(f"the event couldn't be written within {RECORD_TIMEOUT:g} s") from None
        else:
            assert sink is not None
            await asyncio.to_thread(sink.record_event, line)
        return event_id

    def _event_sink(self) -> EventSink | None:
        """The configured sink that takes events, or None for the spool (which this starts, as a check does)."""
        if self._spool is not None:
            self._spool.current()  # start this process's spool and sender, so leftovers are delivered
            return None
        if not callable(getattr(self._sink, "record_event", None)):
            raise EventRefused(NO_EVENT_SINK)
        return cast(EventSink, self._sink)

    def _event_org(self, caller: Claims | None, org: str | None) -> str:
        """The event's org, before its bundle is fetched; an org that can't have a bundle isn't available."""
        if caller is not None and not isinstance(caller, Claims):  # pyright: ignore[reportUnnecessaryIsInstance]
            raise TypeError("caller must be verified Claims or None")
        reason, event_org_id = event_org(caller.org if caller is not None else None, org)
        if reason is not None:
            raise EventRefused(reason)
        assert event_org_id is not None
        if not _UUID.match(event_org_id):
            raise EventRefused(ORG_UNAVAILABLE)
        return event_org_id

    def _event(
        self,
        snapshot: Snapshot,
        caller: Claims | None,
        action: str,
        resource: EventResource | None,
        details: Mapping[str, object] | None,
        org: str | None,
        app: str | None,
    ) -> tuple[str, bytes]:
        """Checks the event, and makes its id and spool line."""
        checked = event_problem(
            snapshot,
            caller_org=caller.org if caller is not None else None,
            credential_app=caller.app if caller is not None else None,
            org=org,
            app=app,
            action=action,
            resource=resource,
            details=OMITTED if details is None else details,
        )
        if not isinstance(checked, CheckedEvent):
            raise EventRefused(checked)
        event_id = uuid7()
        line = event_line(
            event_id=event_id,
            event=checked,
            at=self._wall(),
            principal=(caller.subject_type, caller.subject) if caller is not None else None,
            action=action,
            resource=resource,
        )
        return event_id, line

    # Deciding.

    def _input(self, snapshot: Snapshot, caller: Claims, action: str, resource: Resource) -> LoadInput:
        resource = _resource_in(snapshot, resource)
        return LoadInput(
            principal=Principal(caller.subject_type, caller.subject),
            action=action,
            resource=Located(
                resource.type,
                resource.id,
                resource.app_id or "",
                resource.attributes,
                resource.tags,
                resource.created_by or "",
            ),
            credential_app=caller.app or "",
            now=self._wall(),
        )

    def _decide(self, snapshot: Snapshot, caller: Claims, action: str, resources: Sequence[Resource]) -> list[Decided]:
        """Refuses what the console would refuse before deciding, then decides the rest."""
        answers: list[Decided | None] = [None] * len(resources)
        pending: list[int] = []
        inputs: list[LoadInput] = []
        for index, resource in enumerate(resources):
            located = _resource_in(snapshot, resource)
            problem = snapshot.input_problem(action, located.type, located.app_id or "", located.attributes, located.id)
            if problem:
                answers[index] = Decided(Outcome("not-found", reason=problem), ())
                continue
            pending.append(index)
            inputs.append(self._input(snapshot, caller, action, resource))
        for index, decided in zip(pending, decide(snapshot, inputs), strict=True):
            answers[index] = decided
        return [answer for answer in answers if answer is not None]

    def _single(
        self, snapshot: Snapshot, caller: Claims, action: str, resource: Resource
    ) -> tuple[Decision, list[DecisionRecord]]:
        located = _resource_in(snapshot, resource)
        decided = self._decide(snapshot, caller, action, [resource])[0]
        outcome = decided.outcome
        decision = Decision(
            allowed=outcome.decision == "allow",
            policies=outcome.policies,
            reasons=_reasons(snapshot, outcome.policies, decided.holdings),
            refusal=outcome.reason or None,
            error="; ".join(outcome.errors) or None,
        )
        record = DecisionRecord(
            id=uuid7(),
            org_id=caller.org,
            app_id=located.app_id or "",
            at=self._wall(),
            principal_type=caller.subject_type,
            principal_id=caller.subject,
            action=action,
            resource_type=located.type,
            resource_id=located.id,
            allowed=decision.allowed,
            policies=outcome.policies,
            error=outcome.error_text(),
        )
        return decision, [record]

    def _batch(
        self, snapshot: Snapshot, caller: Claims, action: str, resources: Sequence[Resource]
    ) -> tuple[list[bool], list[DecisionRecord]]:
        """One chunk of at most 200: each item's answer, and one batch record per resource type."""
        decided = self._decide(snapshot, caller, action, resources)
        at = self._wall()
        by_type: dict[str, list[tuple[Resource, Decided]]] = {}
        allowed: list[bool] = []
        for resource, answer in zip(resources, decided, strict=True):
            located = _resource_in(snapshot, resource)
            by_type.setdefault(located.type, []).append((located, answer))
            allowed.append(answer.outcome.decision == "allow")
        records: list[DecisionRecord] = []
        for resource_type, entries in by_type.items():
            policies: dict[str, None] = {}
            items: list[DecisionItem] = []
            for located, answer in entries:
                outcome = answer.outcome
                for policy in outcome.policies:
                    policies[policy] = None
                items.append(
                    DecisionItem(
                        resource_type, located.id, outcome.decision == "allow", outcome.policies, outcome.error_text()
                    )
                )
            records.append(
                DecisionRecord(
                    id=uuid7(),
                    org_id=caller.org,
                    at=at,
                    principal_type=caller.subject_type,
                    principal_id=caller.subject,
                    action=action,
                    resource_type=resource_type,
                    resource_id="",
                    allowed=all(item.allowed for item in items),
                    policies=tuple(policies),
                    items=tuple(items),
                )
            )
        return allowed, records

    # Recording: every record is checked against the console's rules, then made durable, before the check returns.

    def _store(self, records: list[DecisionRecord]) -> str | None:
        for record in records:
            problem = record.problem()
            if problem:
                return f"the decision record isn't valid: {problem}"
            try:
                if self._spool is not None:
                    self._spool.submit(record).result(timeout=RECORD_TIMEOUT)
                else:
                    self._sink.record(record)
            except Exception as error:
                return f"the decision couldn't be recorded: {error}"
        return None

    async def _store_async(self, records: list[DecisionRecord]) -> str | None:
        for record in records:
            problem = record.problem()
            if problem:
                return f"the decision record isn't valid: {problem}"
            try:
                if self._spool is not None:
                    await asyncio.wait_for(_background.await_future(self._spool.submit(record)), RECORD_TIMEOUT)
                else:
                    await asyncio.to_thread(self._sink.record, record)
            except Exception as error:
                return f"the decision couldn't be recorded: {error}"
        return None

    # Signals.

    def _failed(self, action: str, reason: str, start: float) -> Decision:
        now = time.monotonic()
        kind = reason.split(":", 1)[0][:80]
        if now - self._throttle.get(kind, -1e9) >= 10.0:
            self._throttle[kind] = now
            logger.warning("avrik_core_platform: a check for %s denied: %s", action, reason)
        _telemetry.decision("deny", action, (time.perf_counter() - start) * 1000)
        return Decision.failed(reason)

    def _finish(self, action: str, decision: Decision, start: float) -> Decision:
        result = "allow" if decision.allowed else ("not_found" if decision.refusal else "deny")
        _telemetry.decision(result, action, (time.perf_counter() - start) * 1000)
        return decision

    def _count(self, action: str, allowed: list[bool], start: float) -> None:
        milliseconds = (time.perf_counter() - start) * 1000
        for answer in allowed:
            _telemetry.decision("allow" if answer else "deny", action, milliseconds)

    # Closing.

    def close(self, timeout: float = 5.0) -> None:
        """Stops refreshing, and sends what's spooled within ``timeout``; the rest stays on disk for the next start."""
        if self._closed:
            return
        self._closed = True
        _background.unregister_close(self)
        _telemetry.unwatch(self)
        self._bundles.close()
        try:
            self._sink.close(timeout)
        finally:
            if self._owns_http:
                self._http.close()

    async def aclose(self, timeout: float = 5.0) -> None:
        await asyncio.to_thread(self.close, timeout)

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self, kind: type[BaseException] | None, error: BaseException | None, trace: TracebackType | None
    ) -> None:
        await self.aclose()


def _has_org(caller: object) -> bool:
    return isinstance(caller, Claims) and bool(caller.org)


def _resource_in(snapshot: Snapshot, resource: Resource) -> Resource:
    if resource.type == "platform::Org":
        return Resource(resource.type, snapshot.org, None, resource.attributes, resource.tags, resource.created_by)
    # An App is in itself, whatever the caller passed, as the console places it.
    if resource.type == "platform::App":
        return Resource(
            resource.type, resource.id, resource.id, resource.attributes, resource.tags, resource.created_by
        )
    return resource


def _reasons(snapshot: Snapshot, policies: Sequence[str], holdings: Sequence[Holding]) -> tuple[Reason, ...]:
    out: list[Reason] = []
    for policy_id in policies:
        label = snapshot.policy_labels.get(policy_id)
        if label is None:
            out.append(Reason(kind=""))
            continue
        role = ""
        if label.kind == "rule":
            for holding in holdings:
                if not role and label.permission_set_id in snapshot.roles.get(holding.role, []):
                    role = snapshot.role_labels.get(holding.role, "")
        out.append(Reason(kind=label.kind, role=role, permission_set=label.permission_set, rule=label.rule))
    return tuple(out)
