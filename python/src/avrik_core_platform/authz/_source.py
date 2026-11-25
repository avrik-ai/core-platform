"""Reading bundles from the console's database, and reporting through its audit inbox (docs/python.md, "Backends and
the database"). Nothing calls the console.

The database role needs SELECT on published_manifest, published_bundles and published_keys and INSERT on
audit_inbox, nothing else (docs/database.md, section 4).
"""

from __future__ import annotations

import json
import logging
import threading
import time
import uuid
from collections.abc import Callable
from contextlib import AbstractContextManager, suppress
from typing import Any, Protocol

from .. import _background, trust
from ._bundle import BundleError, Snapshot

logger = logging.getLogger("avrik_core_platform")

Connect = Callable[[], AbstractContextManager[Any]]
"""Returns a DB-API connection to use in a ``with`` block, such as ``lambda: psycopg.connect(url)`` or a psycopg pool's
``pool.connection``."""


INSERT_BATCH = """
insert into core_platform.audit_inbox (backend_id, stream, batch, kind, payload, previous, signature)
values (%s::uuid, %s::uuid, %s, %s, %s, %s, %s)
"""


class Duplicate(Exception):
    """The batch is already in the inbox: it was delivered."""


class _Store(Protocol):
    def manifest(self) -> trust.ManifestRow | None: ...
    def bundle(self, org: str) -> trust.BundleRow | None: ...
    def keys(self) -> trust.KeysRow | None: ...
    def insert(self, batch: trust.Batch) -> None: ...


class _SqlStore:
    def __init__(self, connect: Connect) -> None:
        self._connect = connect

    def _one(self, query: str, args: tuple[Any, ...] = ()) -> tuple[Any, ...] | None:
        with self._connect() as connection:
            cursor = connection.cursor()
            try:
                cursor.execute(query, args)
                return cursor.fetchone()
            finally:
                cursor.close()

    def manifest(self) -> trust.ManifestRow | None:
        row = self._one("select key_version, body, signature from core_platform.published_manifest where id")
        return trust.ManifestRow(int(row[0]), str(row[1]), str(row[2])) if row else None

    def bundle(self, org: str) -> trust.BundleRow | None:
        row = self._one(
            "select org_id::text, version, key_version, nonce, payload, signature"
            " from core_platform.published_bundles where org_id = %s::uuid",
            (org,),
        )
        if not row:
            return None
        return trust.BundleRow(str(row[0]), int(row[1]), int(row[2]), str(row[3]), str(row[4]), str(row[5]))

    def keys(self) -> trust.KeysRow | None:
        row = self._one("select version, key_version, jwks, signature from core_platform.published_keys where id")
        return trust.KeysRow(int(row[0]), int(row[1]), str(row[2]), str(row[3])) if row else None

    def insert(self, batch: trust.Batch) -> None:
        with self._connect() as connection:
            cursor = connection.cursor()
            try:
                cursor.execute(
                    INSERT_BATCH,
                    (
                        batch.backend_id,
                        batch.stream,
                        batch.batch,
                        batch.kind,
                        batch.payload,
                        batch.previous,
                        batch.signature,
                    ),
                )
                connection.commit()
            except Exception as error:
                with suppress(Exception):
                    connection.rollback()
                if getattr(error, "sqlstate", None) == "23505" or getattr(error, "pgcode", None) == "23505":
                    raise Duplicate() from None
                raise
            finally:
                cursor.close()


def _log(event: str, reason: str) -> None:
    logger.warning(json.dumps({"event": event, "reason": reason}))


class DatabaseSource:
    """Bundles and token keys from the console's database, checked against the pinned root public keys, and
    decision records and module events into its audit inbox, each batch signed with the backend's key.

    ``secrets`` usually come from ``trust.env_secrets()``. Each process writes its own stream of batches.
    """

    def __init__(
        self,
        connect: Connect,
        secrets: trust.Secrets,
        poll: float = 15.0,
        *,
        _store: _Store | None = None,
        _now: Callable[[], float] = time.time,
    ) -> None:
        self._store: _Store = _store or _SqlStore(connect)
        self._secrets = secrets
        self._poll = poll
        self._now = _now
        self._lock = threading.Lock()
        self._manifest: trust.Manifest | None = None
        self._read_at = 0.0
        self._send_lock = threading.Lock()
        self._start_stream()
        _background.reset_after_fork(self)

    def _start_stream(self) -> None:
        self.stream = str(uuid.uuid4())
        self.batch = 0
        self.previous = trust.FIRST_PREVIOUS
        self._pending: trust.Batch | None = None

    def _after_fork(self) -> None:
        """A forked child is another process: it writes its own stream, and reads the manifest again."""
        self._lock = threading.Lock()
        self._send_lock = threading.Lock()
        self._manifest = None
        self._start_stream()

    def __repr__(self) -> str:
        return f"DatabaseSource(backend_id={self._secrets.backend_id!r})"

    def manifest(self) -> trust.Manifest:
        """The latest acceptable manifest, read again once ``poll`` has passed. With none acceptable, the last one
        is kept until it expires; then this raises, so checks deny."""
        with self._lock:
            now = self._now()
            if self._manifest is not None and now - self._read_at < self._poll:
                return self._manifest
            problem = "nothing is published yet"
            try:
                row = self._store.manifest()
                if row is not None:
                    self._manifest = trust.verify_manifest(self._secrets.root_keys, row, now, self._manifest)
                    self._read_at = now
                    return self._manifest
            except trust.Tampered as error:
                problem = str(error)
                _log("core-platform.tamper", problem)
            except trust.Stale as error:
                problem = str(error)
                _log("core-platform.stale", problem)
            except Exception as error:
                problem = f"the database couldn't be read: {type(error).__name__}"
            last = self._manifest
            if last is not None and now * 1000 <= last.expires + trust.CLOCK_SKEW * 1000:
                return last
            raise ConnectionError(f"no current manifest: {problem}")

    def fetch(self, org: str, etag: str) -> tuple[int, Snapshot | None, str]:
        """(200, snapshot, version), (304, None, etag) or (404, None, "") for an org that's unknown or locked."""
        manifest = self.manifest()
        entry = manifest.orgs.get(org)
        if entry is None:
            return 404, None, ""
        version, locked, digest = entry
        if locked:
            # The console found the org's records changed outside it: deny everything in it until it's repaired.
            _log("core-platform.tamper", f"org {org} is locked")
            return 404, None, ""
        if str(version) == etag:
            return 304, None, etag
        row = self._store.bundle(org)
        if row is None:
            _log("core-platform.tamper", f"org {org}'s bundle is missing")
            raise trust.Tampered(f"org {org}'s bundle is missing")
        try:
            plain = trust.open_bundle(self._secrets, row, version, digest)
        except trust.Tampered as error:
            _log("core-platform.tamper", str(error))
            raise
        try:
            return 200, Snapshot(json.loads(plain)), str(version)
        except (ValueError, TypeError, AttributeError) as error:
            raise BundleError(f"the bundle couldn't be read: {error}") from None

    def token_keys(self) -> bytes:
        """The console's token verification keys (a JWKS document), checked against the manifest."""
        manifest = self.manifest()
        row = self._store.keys()
        if row is None:
            raise ConnectionError("no token keys are published yet")
        try:
            trust.verify_keys(self._secrets.root_keys, row, manifest.keys)
        except trust.Tampered as error:
            _log("core-platform.tamper", str(error))
            raise
        return row.jwks.encode()

    def _deliver(self, kind: str, lines: list[bytes]) -> None:
        with self._send_lock:
            if self._pending is not None:
                self._send()
            payload = "[" + ",".join(line.decode() for line in lines) + "]"
            self._pending = trust.sign_batch(self._secrets, self.stream, self.batch + 1, kind, self.previous, payload)
            self._send()

    def _send(self) -> None:
        pending = self._pending
        assert pending is not None
        try:
            self._store.insert(pending)
        except Duplicate:
            pass  # sent before, and its answer was lost
        except Exception as error:
            raise ConnectionError(f"the inbox couldn't be written: {type(error).__name__}") from None
        self.batch, self.previous, self._pending = pending.batch, trust.link(pending.signature), None

    def send_decisions(self, lines: list[bytes], timeout: float) -> None:
        del timeout
        self._deliver("decisions", lines)

    def send_events(self, lines: list[bytes], timeout: float) -> None:
        del timeout
        self._deliver("events", lines)
