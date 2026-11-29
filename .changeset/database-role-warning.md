---
"@avrik-ai/core-platform": patch
---

A production console warns once at start when it connects to the database as a superuser or as the role that owns the
platform's tables, and `core-platform trust status` says the same. Such a role can turn off the triggers that guard
platform records, so anything that can run SQL through the console's connection can too. `docs/database.md`, section
8, has the roles to create.
