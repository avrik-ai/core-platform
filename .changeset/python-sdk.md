---
"@avrik-ai/core-platform": minor
---

Add the Python SDK, `avrik-core-platform` on PyPI, released with the same version as the npm package and the Go
module ([docs/python.md](../docs/python.md)).

- **Tokens**: `Verifier` checks the console's short-lived tokens offline, with a key cache that survives console
  outages and verifies rotated keys at once. `ServiceTokens` exchanges a service account key for a short-lived token.
- **Authorization**: `Authorizer` decides locally from each org's bundle with the console's answers, including the
  checks the console makes before deciding and the paid module gates. It refreshes bundles in the background, never
  waits on a slow console while a bundle is under a minute old, and fails closed.
- **Decision records**: every decision is written to a durable spool before the check returns and delivered to the
  audit log, with Go's file format, so Go and Python processes can share a folder. Records the console refuses are
  set aside; the spool's limit makes checks deny rather than go unaudited.
- **Cloud access and licensing**: `CloudAccess` gets a connected account's short-lived credentials; `licensing.verify`
  checks a paid module's license keys offline.
- **Integrations**: FastAPI dependencies and exception handlers (401 and 404 in the platform's error shape), gRPC
  interceptors for sync and async servers (`UNAUTHENTICATED` and `NOT_FOUND`), and OpenTelemetry metrics.
- **Parity**: the SDK's tests run the shared token, authorization and license fixtures, and drive it against a
  console on real Postgres.
- **CI and releases**: a `python` job in `pnpm ci:local` on Python 3.12 and 3.13; the preflight needs uv 0.13.0. The
  release builds every artifact before publishing any, publishes the Python package to PyPI with `UV_PUBLISH_TOKEN`,
  and its rehearsal installs it from a local index and runs a smoke check against the image's console.
- **License allow-list**: moved to `scripts/license-allow-list.json`, shared by the npm and Python checks.
- **Removed**: the copyable examples `docs/examples/authorize.py`, `verify_token.py` and `cloud_access.py`; the SDK
  replaces them.
