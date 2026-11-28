---
"@avrik-ai/core-platform": patch
---

Security: the Go and Python authorizers deliver only leftover spool files their own user's processes left. A file
another user owns, one that others can write, or a symbolic link is left alone and logged. Before, any matching file
in the spool folder, by default the system's temporary one, was delivered as the backend's own audit records.
