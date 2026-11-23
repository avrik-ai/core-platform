---
"@avrik-ai/core-platform": patch
---

Fix the issues a pre-launch review found.

- **Return paths**: a refused email or reset link's `callbackURL`, and every screen's return path, go only to this
  site. Paths a browser would take elsewhere, such as `/\t/evil.example`, are refused.
- **Identity provider addresses**: an OIDC connection's discovery document, key set, token and user info endpoints
  must be public https addresses, unless their origin is in `trustedOrigins` (the CLI reads
  `CORE_PLATFORM_TRUSTED_ORIGINS`). Errors no longer echo what the address answered.
- **Account lockout**: each sign-in attempt is counted before its password is checked, so parallel attempts can't get
  past 10 failures. A production console without `ipAddress` warns once at startup.
- **Go authorizer**: with this version's bundle, which adds `actions[].appliesTo` and `resourceTypes`, it refuses an
  undeclared action or resource type, an App-scoped resource without its App, and an action on a type it doesn't
  apply to, as the console does.
- **Modules in Apps**: turning modules on and off at once no longer loses one of the changes.
- **Migrations**: each statement waits at most 10 seconds for a table lock (`ddlLockTimeoutMs`,
  `core-platform migrate --ddl-lock-timeout`), then the run fails and changes nothing. `pnpm check` refuses a new index
  on an existing table without a `-- locks:` reason. docs/database.md explains upgrading a large audit log.
- **Connections**: `corePlatformPoolOptions()` and `watchPool()` in `./db` give a pool timeouts, and keep a dropped idle
  connection from ending the process. The reference console and the product starter use them.
- **Scheduled work**: license notices and key expiry warnings left claimed by a run that stopped are sent by a run
  more than 30 minutes later. Migration 0019 adds `api_keys.expiry_warning_claimed_at`. Background cloud account checks
  run through Next's `after()`, so serverless runtimes finish them.
- **List screens**: Apps, teams, App members and cloud accounts load every page, up to 1,000 rows, and say when they
  stop there.
