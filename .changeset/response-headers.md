---
"@avrik-ai/core-platform": patch
---

Security: the console's proxy also sets `Strict-Transport-Security` on requests that came over https,
`Cross-Origin-Opener-Policy: same-origin` and a `Permissions-Policy` that turns off device features the console
doesn't use. The example consoles no longer send `X-Powered-By` (docs/console.md).
