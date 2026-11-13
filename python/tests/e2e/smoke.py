"""The release rehearsal's smoke check of an installed avrik-core-platform (feature 010, task T053).

Given a console's base URL, a backend credential and a service account key, it exchanges the key for a short-lived
token, verifies it, makes a check, waits for the check's record to be delivered, and prints one JSON line. It exits 0
only if every step succeeds. It uses only the installed package, so it runs from a fresh environment.

Usage: python smoke.py --base <url> --backend-credential acb_… --key acp_… [--issuer <the console's base URL>]

``--issuer`` is the URL the console issues tokens for, when it differs from the address used to reach it.
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path

import avrik_core_platform
from avrik_core_platform.auth import Verifier
from avrik_core_platform.authz import Authorizer, Resource
from avrik_core_platform.tokens import ServiceTokens


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", required=True)
    parser.add_argument("--backend-credential", required=True)
    parser.add_argument("--key", required=True)
    parser.add_argument("--issuer", default=None)
    args = parser.parse_args()
    result: dict[str, object] = {"version": avrik_core_platform.__version__}
    try:
        token = ServiceTokens(args.base, args.key).get()
        result["exchanged"] = True
        with Verifier(args.issuer or args.base, jwks_url=f"{args.base}/api/core-platform/v1/auth/jwks") as verifier:
            claims = verifier.verify(token)
        result["verified"] = claims.subject_type
        spool = tempfile.mkdtemp(prefix="avrik-smoke-")
        authorizer = Authorizer(args.base, args.backend_credential, spool_dir=spool)
        decision = authorizer.check(claims, "platform:org:read", Resource("platform::Org"))
        result["decided"] = decision.error is None
        result["allowed"] = decision.allowed
        authorizer.close(timeout=20)
        # A clean close removes the spool file once every record is delivered.
        result["delivered"] = not any(Path(spool).glob("core-platform-authz-*.spool"))
    except Exception as error:
        result["error"] = f"{type(error).__name__}: {error}"
    print(json.dumps(result), flush=True)
    ok = result.get("exchanged") and result.get("verified") and result.get("decided") and result.get("delivered")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
