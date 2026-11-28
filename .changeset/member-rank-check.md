---
"@avrik-ai/core-platform": patch
---

Security: an admin can suspend or remove a member only when they could grant that member's administrative access
themselves. A User Admin can no longer suspend or remove an Org Owner, Org Admin or Security Admin; roles for a
product's modules don't count, so ordinary members are managed as before. Before, `platform:user:manage` alone was
enough to suspend every owner but the last (docs/directory.md).
