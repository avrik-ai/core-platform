"""Drives the token exchange and the verifier against a console, for tests/db/auth/python-tokens.test.ts (task T021).

Prints one JSON line per phase: "verified" after exchanging the key and verifying the token, then, after "revoked"
on stdin, "refused" with the status the console gave a new exchange.
"""

from __future__ import annotations

import argparse
import json
import sys

from avrik_core_platform.auth import Verifier
from avrik_core_platform.errors import CredentialRefused
from avrik_core_platform.tokens import ServiceTokens


def emit(**value: object) -> None:
    print(json.dumps(value), flush=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", required=True, help="where the console's routes are served")
    parser.add_argument("--issuer", required=True, help="the console's base URL, which tokens are issued for")
    parser.add_argument("--key", required=True)
    args = parser.parse_args()

    tokens = ServiceTokens(args.base, args.key)
    token = tokens.get()
    with Verifier(args.issuer, jwks_url=f"{args.base}/api/core-platform/v1/auth/jwks") as verifier:
        claims = verifier.verify(token)
    emit(
        phase="verified",
        subject=claims.subject,
        subject_type=claims.subject_type,
        org=claims.org,
        app=claims.app,
        via=claims.via,
        credential_id=claims.credential_id,
        reused=tokens.get() == token,
    )

    for line in sys.stdin:
        if line.strip() == "revoked":
            break
    try:
        ServiceTokens(args.base, args.key).get()
    except CredentialRefused as error:
        emit(phase="refused", status=error.status, code=error.code)
        return 0
    emit(phase="not-refused")
    return 1


if __name__ == "__main__":
    sys.exit(main())
