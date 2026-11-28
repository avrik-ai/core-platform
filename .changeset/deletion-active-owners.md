---
"@avrik-ai/core-platform": patch
---

Security: only an active member who holds Org Owner, directly or through a team that still exists, can see or cancel
an org's scheduled deletion. Before, a suspended owner, or a member of a removed team that had held Org Owner, could
cancel it against the active owners' decision (docs/directory.md).
