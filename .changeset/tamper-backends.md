---
"@avrik-ai/core-platform": minor
---

Backends authorize from the database, with no path to the console (docs/authz.md, "Backends and the database").

- The console publishes, every few seconds, a manifest signed with the installation's publishing key, each org's
  bundle encrypted with the bundle read key and signed, and the token keys signed. The manifest expires after five
  minutes (`createConsole({ trust: { publishExpirySeconds } })`), so a backend never acts on an old copy for long.
- `core-platform trust backend add|list|revoke` registers backends. Each gets its own signing key, shown once, and
  reports decision records and module events in signed, linked batches through `audit_inbox`, which the console
  collects. A forged, replayed or out-of-order batch raises a tamper alert and adds nothing.
- Go: `authz.NewDatabaseSource` with `trust.EnvSecrets()`, `authz.Options{Source}` and
  `auth.VerifierOptions{KeySource}`. Python: `DatabaseSource`, `Authorizer(source=…)`, `Verifier(key_source=…)` and
  `avrik_core_platform.trust`. Both read the database through a `core_platform_backend` role that can read only the
  published tables and add to the inbox (docs/database.md, section 4).
- The HTTP path with a backend credential still works for now.
