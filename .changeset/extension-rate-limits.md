---
"@avrik-ai/core-platform": minor
---

Let an extension's sign-in provider set Better Auth's rate limits for its own paths with `rateLimits`, or turn them
off with `false` where it limits requests itself. `defineExtension` refuses rules for the paths core-platform limits.
