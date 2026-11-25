---
"@avrik-ai/core-platform": minor
---

Records that don't verify grant nothing (docs/security.md).

- Authorization is decided from records whose seals verify. A group of records that no longer matches its signed
  statement, or whose permission sets, policies, sign-in requirements or org record fail, grants nothing until it's
  repaired; a membership, service account, team or App that fails counts as disabled.
- Sessions are sealed. A session, the person it names and their sign-in accounts must verify before anyone signs in
  and on every request, and so must password reset and sign-in state records. Sessions from before this upgrade stop
  working, so people sign in again.
- API keys, personal tokens, the records they depend on and the token-signing keys must verify; only verified keys
  are published at `/auth/jwks`.
- Every failure is recorded as a `platform:trust:tamper-detected` audit record and a `core-platform.tamper` log line,
  at most once an hour each. People who may read the org's audit log see a notice in the console, and
  `POST /api/core-platform/v1/audit/tamper/acknowledge` resolves the alerts once the org's records verify again.
- `core-platform trust verify` reports every record that fails.
