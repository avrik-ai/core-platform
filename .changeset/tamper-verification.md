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
- Before it seals anything, the platform checks that the `core_platform` schema's triggers, rules, row policies,
  defaults and functions are its migrations' own, and that the session finds Postgres's functions first. After an
  upgrade, consoles still on the older version refuse changes until they're replaced.
- An installation stays protected: its record of protection and of its key versions can't be cleared, a console that
  has seen it protected keeps treating it so, and `core-platform trust upgrade` won't seal records that changed since
  the platform wrote them unless given `--accept-changes`, and never once the installation was protected.
- A group whose signed statement was removed isn't signed again by the next change, and backend credentials must
  verify too.
