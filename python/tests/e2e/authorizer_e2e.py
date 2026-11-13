"""Drives an Authorizer against a real console, for tests/db/authz/python-backend.test.ts (task T039).

Modes, each printing JSON lines:

- measure: times checks and 100-item filters with the spool on (record writes included), then waits for "changed" on
  stdin and reports how long the change took to apply; closes, and reports how many records it made.
- outage: makes --checks checks while the console refuses records, then waits to be killed (SIGKILL).
- deliver: starts with the same spool folder, makes one check, waits until no leftover file is left, and closes.
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import sys
import time
from datetime import UTC, datetime, timedelta

from avrik_core_platform.auth import Claims
from avrik_core_platform.authz import Authorizer, Resource


def emit(**value: object) -> None:
    print(json.dumps(value), flush=True)


def p95(samples: list[float]) -> float:
    return sorted(samples)[len(samples) * 95 // 100]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["measure", "outage", "deliver"], default="measure")
    parser.add_argument("--base", required=True)
    parser.add_argument("--credential", required=True)
    parser.add_argument("--org", required=True)
    parser.add_argument("--user", required=True)
    parser.add_argument("--app", required=True)
    parser.add_argument("--action", default="demo:project:read")
    parser.add_argument("--refresh", type=float, default=30.0)
    parser.add_argument("--measure", type=int, default=200)
    parser.add_argument("--checks", type=int, default=50)
    parser.add_argument("--spool", required=True)
    args = parser.parse_args()

    authorizer = Authorizer(args.base, args.credential, spool_dir=args.spool, refresh=args.refresh)
    caller = Claims(
        subject=args.user,
        subject_type="user",
        org=args.org,
        app=None,
        modules=(),
        via="session",
        credential_id=None,
        expires_at=datetime.now(UTC) + timedelta(minutes=15),
        token_id="e2e",
    )
    resource = Resource("demo::Project", "p1", args.app)
    records = 0

    def check() -> tuple[bool, float]:
        nonlocal records
        start = time.perf_counter()
        decision = authorizer.check(caller, args.action, resource)
        records += 1
        return decision.allowed, (time.perf_counter() - start) * 1000

    if args.mode == "outage":
        allowed = [check()[0] for _ in range(args.checks)]
        emit(phase="spooled", decisions=records, allowed=all(allowed))
        time.sleep(600)  # killed here
        return 1

    if args.mode == "deliver":
        check()
        deadline = time.monotonic() + 60
        mine = f"-{os.getpid()}-"
        left: list[str] = []
        while time.monotonic() < deadline:
            left = [
                path for path in glob.glob(os.path.join(args.spool, "core-platform-authz-*.spool")) if mine not in path
            ]
            if not left:
                break
            time.sleep(0.2)
        authorizer.close(timeout=10)
        emit(phase="delivered", decisions=records, leftovers=len(left))
        return 0

    allowed, _ = check()  # the first check fetches the bundle
    singles = [check()[1] for _ in range(args.measure)]
    page = [Resource("demo::Project", f"p{index}", args.app) for index in range(100)]
    batches: list[float] = []
    for _ in range(30):
        start = time.perf_counter()
        authorizer.filter(caller, args.action, page)
        records += 1
        batches.append((time.perf_counter() - start) * 1000)
    emit(phase="measured", allowed=allowed, p95ms=round(p95(singles), 3), batchP95ms=round(p95(batches), 3))

    for line in sys.stdin:
        if line.strip() == "changed":
            break
    start = time.monotonic()
    denied = False
    while time.monotonic() - start < 70:
        ok, _ = check()
        if not ok:
            denied = True
            break
        time.sleep(0.2)
    emit(phase="changed", denied=denied, seconds=time.monotonic() - start)
    authorizer.close(timeout=10)
    emit(phase="closed", records=records)
    return 0


if __name__ == "__main__":
    sys.exit(main())
