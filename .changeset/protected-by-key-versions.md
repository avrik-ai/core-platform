---
"@avrik-ai/core-platform": patch
---

Security: an installation with recorded key versions is treated as protected even when its record of protection was
cleared in the database, so a process that starts afterwards, such as an operator's command, still checks every seal
and statement. And a production console no longer starts when it can't check the installation's protection, for
example because the database is down: before, it logged the failure and served without the check (docs/security.md).
