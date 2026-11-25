---
"@avrik-ai/core-platform": minor
---

Platform records are sealed against changes made directly in the database (docs/security.md).

- Every record that grants, shapes or restricts access carries a keyed seal, and each group of records has a signed
  statement, so a record changed, inserted, deleted or put back with SQL no longer verifies.
- The keys come from an installation key held outside the database: `CORE_PLATFORM_MASTER_KEY` or
  `CORE_PLATFORM_MASTER_KEY_FILE`, created with `core-platform trust init`. Outside production a development key is
  created automatically. `createConsole()` takes `trust: { keys }` for a key provider of your own.
- A protected installation refuses SQL that changes a sealed record unless the platform made it. Fix data with the
  operator commands instead.
- `core-platform trust upgrade` protects an existing installation once; `core-platform seed` protects a new one. A
  production console refuses to start until the installation is protected, or with a key that isn't its own.
- `core-platform trust status` and `core-platform trust public` report the protection and print the root public value.
