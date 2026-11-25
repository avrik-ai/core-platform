---
"@avrik-ai/core-platform": minor
---

The audit log shows whether it was altered (docs/security.md).

- Every 15 seconds, one console instance closes a segment per org over the records at least a minute old: each record's
  checksum, keyed with the installation key, and a chain value over the segment before. Each instance remembers the
  latest segment it has seen.
- `core-platform audit verify` reports a record edited, removed (unless retention removed it), or written outside
  the chain, a segment changed, and the newest segments removed.
- `core-platform trust upgrade` chains the records written before protection.
