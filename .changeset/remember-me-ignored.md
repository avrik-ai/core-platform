---
"@avrik-ai/core-platform": patch
---

Security: `rememberMe` in a sign-in request is ignored. A client that sent `rememberMe: false` got a session that the
idle limit couldn't measure: with `session.maxHours` under 24 it never timed out for inactivity. Every session now
slides with activity, as the idle limit expects (docs/auth.md).
