---
"@avrik-ai/core-platform": patch
---

Security: request bodies are read with a limit, counted as the bytes arrive: 1 MB for JSON, 512 KB for an uploaded
image, 16 MB for a backend's batch. Before, a JSON body of any size was read into memory, and an upload's limit
relied on the `content-length` header, which a sender can leave out or misstate.
