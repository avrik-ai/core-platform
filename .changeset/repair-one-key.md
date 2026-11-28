---
"@avrik-ai/core-platform": patch
---

Security: `core-platform trust repair` accepts only the repaired state key's counter. Before, it replaced this
instance's counters for every state key with the database's, so repairing one key also accepted any other that had
been put back from an older copy, with no `accept-restore` and no record of it (docs/security.md, section 5).
