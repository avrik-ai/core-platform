"""Drives CloudAccess against a console with the simulated provider, for tests/db/cloud/python-access.test.ts (T048).

Prints "granted" (a permitted caller's access, and whether a second request was served from memory) and "refused"
(an unpermitted caller's answer); after "failing <account id>" on stdin, "unavailable" with that account's answer.
"""

from __future__ import annotations

import argparse
import json
import sys

import httpx

from avrik_core_platform.cloudaccess import CloudAccess, NotFound, Unavailable


def emit(**value: object) -> None:
    print(json.dumps(value), flush=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", required=True)
    parser.add_argument("--token", required=True, help="a permitted caller's token")
    parser.add_argument("--other-token", required=True, help="a caller without the action")
    parser.add_argument("--account", required=True)
    parser.add_argument("--app", required=True)
    parser.add_argument("--action", required=True)
    args = parser.parse_args()

    requests = 0

    def count(_request: httpx.Request) -> None:
        nonlocal requests
        requests += 1

    http = httpx.Client(event_hooks={"request": [count]}, timeout=15)
    cloud = CloudAccess(args.base, args.token, http=http)
    access = cloud.access(args.account, args.app, args.action)
    again = cloud.access(args.account, args.app, args.action)
    emit(
        phase="granted",
        account=access.account_id,
        expires=access.expires_at.isoformat(),
        has_keys=bool(access.access_key_id and access.secret_access_key and access.session_token),
        reused=again is access,
        requests=requests,
        secret_in_repr=access.secret_access_key in repr(access),
    )
    try:
        CloudAccess(args.base, args.other_token).access(args.account, args.app, args.action)
        emit(phase="refused", answer="granted")
    except NotFound as error:
        emit(phase="refused", answer="not_found", status=error.status)

    failing = ""
    for line in sys.stdin:
        if line.startswith("failing "):
            failing = line.split()[1]
            break
    try:
        CloudAccess(args.base, args.token).access(failing, args.app, args.action)
        emit(phase="unavailable", answer="granted")
    except Unavailable as error:
        emit(phase="unavailable", answer="unavailable", status=error.status)
    return 0


if __name__ == "__main__":
    sys.exit(main())
