---
"@avrik-ai/core-platform": patch
---

Security: the Python SDK's signing-key refresh survives any error from its key source. Before, when keys were read
from the database, one database error ended the refresh thread for good, so a signing key removed from the published
set stayed trusted in that process until it restarted. And until the first key set loads, the SDK fetches at most
once every 10 seconds, not once per request, so unauthenticated requests can't tie up every worker while the console
is unreachable (docs/python.md).
