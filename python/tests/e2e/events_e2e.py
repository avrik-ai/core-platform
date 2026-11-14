"""Records module events against a real console, for the feature 011 backend tests (task T031), as
go/authz/internal/e2e -event does for Go.

The caller is the verified --token, or --user (unverified, for tests), or none: the backend acting on its own, which
needs --org. Records the event from the flags --count times or, with --stdin, one per JSON line read from stdin, each
shaped like the shared fixtures' events: {"org"?, "app"?, "action", "resource"?: {"type", "id", "app"?}, "details"?}.

Prints one JSON line per event, {"phase": "recorded", "id"} or {"phase": "refused", "reason"}, then closes, which
sends the spool, and prints {"phase": "closed", "ids", "refusals", "leftovers"}: the recorded ids in order, the
refusal reasons in order, and how many spool files are left in --spool (0 once everything was delivered).
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import sys
from datetime import UTC, datetime, timedelta
from typing import Any

from avrik_core_platform.auth import Claims, Verifier
from avrik_core_platform.authz import Authorizer, EventRefused, EventResource
from avrik_core_platform.authz._spool import DEFAULT_MAX


def emit(**value: object) -> None:
    print(json.dumps(value), flush=True)


def caller_of(args: argparse.Namespace) -> Claims | None:
    if args.token:
        with Verifier(args.issuer or args.base) as verifier:
            return verifier.verify(args.token)
    if args.user:
        return Claims(
            subject=args.user,
            subject_type=args.subject_type,
            org=args.caller_org or args.org,
            app=args.caller_app or None,
            modules=(),
            via="session",
            credential_id=None,
            expires_at=datetime.now(UTC) + timedelta(minutes=15),
            token_id="e2e",
        )
    return None


def from_flags(args: argparse.Namespace) -> dict[str, Any]:
    event: dict[str, Any] = {"action": args.action}
    if args.org:
        event["org"] = args.org
    if args.app:
        event["app"] = args.app
    if args.resource_type:
        event["resource"] = {"type": args.resource_type, "id": args.resource_id, "app": args.resource_app or None}
    if args.details:
        event["details"] = json.loads(args.details)
    return event


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", required=True, help="the console's base URL")
    parser.add_argument("--credential", required=True, help="a backend credential (acb_…)")
    parser.add_argument("--spool", required=True, help="the spool folder")
    parser.add_argument("--spool-max", type=int, default=DEFAULT_MAX)
    parser.add_argument("--token", default="", help="the caller's access token, verified against --issuer")
    parser.add_argument("--issuer", default="", help="the token issuer; default --base")
    parser.add_argument("--user", default="", help="an unverified caller's id, without --token")
    parser.add_argument("--subject-type", choices=["user", "service_account"], default="user")
    parser.add_argument("--caller-org", default="", help="with --user: the caller's org; default --org")
    parser.add_argument("--caller-app", default="", help="with --user: the App the caller's credential is limited to")
    parser.add_argument("--org", default="", help="the event's org; required without a caller")
    parser.add_argument("--app", default="", help="the App of an event about no resource")
    parser.add_argument("--action", default="")
    parser.add_argument("--resource-type", default="", help="the resource's Cedar type; none without it")
    parser.add_argument("--resource-id", default="")
    parser.add_argument("--resource-app", default="", help="the resource's App; none for an org-level resource")
    parser.add_argument("--details", default="", help="the details, a JSON object")
    parser.add_argument("--count", type=int, default=1)
    parser.add_argument("--stdin", action="store_true", help="one event per JSON line on stdin, until EOF")
    parser.add_argument("--refresh", type=float, default=30.0)
    args = parser.parse_args()

    caller = caller_of(args)
    authorizer = Authorizer(
        args.base, args.credential, spool_dir=args.spool, spool_max=args.spool_max, refresh=args.refresh
    )
    # One line at a time, so a test can act between events (stop the console, say) and read each answer as it comes.
    events = (
        (json.loads(line) for line in iter(sys.stdin.readline, "") if line.strip())
        if args.stdin
        else iter([from_flags(args)] * args.count)
    )

    ids: list[str] = []
    refusals: list[str] = []
    for event in events:
        raw = event.get("resource")
        resource = EventResource(raw["type"], raw.get("id", ""), raw.get("app")) if raw is not None else None
        try:
            event_id = authorizer.record_event(
                caller,
                event["action"],
                resource=resource,
                details=event.get("details"),
                org=event.get("org"),
                app=event.get("app"),
            )
        except EventRefused as refused:
            refusals.append(refused.reason)
            emit(phase="refused", reason=refused.reason)
            continue
        ids.append(event_id)
        emit(phase="recorded", id=event_id)

    authorizer.close(timeout=10)
    left = glob.glob(os.path.join(glob.escape(args.spool), "core-platform-authz-*.spool"))
    emit(phase="closed", ids=ids, refusals=refusals, leftovers=len(left))
    return 0


if __name__ == "__main__":
    sys.exit(main())
