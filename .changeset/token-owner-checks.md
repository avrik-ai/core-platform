---
"@avrik-ai/core-platform": patch
---

Security: the console now refuses a person's short-lived token as soon as they are suspended or removed, leave the
token's org, or the org or App is removed, as it already did for keys, personal tokens and sessions. Before, such a
token kept working at the console until it expired, up to 15 minutes later (docs/auth.md).
