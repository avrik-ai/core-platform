---
"@avrik-ai/core-platform": minor
---

Sign in with Apple and with LinkedIn (docs/auth.md). Apple takes its Services ID, Team ID, Key ID and `.p8` key, in
code or as `CORE_PLATFORM_APPLE_*` settings; core-platform makes and renews Apple's client secret, accepts its form-post
callback from Apple's origin only, and keeps the name Apple sends on the first sign-in. LinkedIn uses its OpenID
Connect sign-in, with `CORE_PLATFORM_LINKEDIN_CLIENT_ID` and `_SECRET`. The sign-in screens have buttons for both.
