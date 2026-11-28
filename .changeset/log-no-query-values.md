---
"@avrik-ai/core-platform": patch
---

Security: when a database query fails, the log gets the database's error code, constraint and first line, and no longer
the statement and the values bound to it. Those values could be email addresses, session tokens and hashes, readable
by anyone with access to the logs.
