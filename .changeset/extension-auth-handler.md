---
"@avrik-ai/core-platform": minor
---

Give extensions `services.auth.handler`, the console's Better Auth handler for requests under `/api/auth`, so an
extension route can serve a plugin's endpoints at another address, hooks and rate limits included. It's null in
one-off commands.
