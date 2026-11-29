---
"@avrik-ai/core-platform": patch
---

Docs: the Go `MaxStale` and Python `max_stale` options now say what they bound. Reading the database, a bundle is used
while the last manifest hasn't expired (five minutes by default), not for `MaxStale`; the option's comment said
otherwise.
