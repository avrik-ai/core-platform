---
"@avrik-ai/core-platform": patch
---

With self sign-up off, a social provider creates an account only for an email it verified that has a pending
invitation, whatever the sign-in asks for: asking to sign up (`requestSignUp`) no longer gets past it. Invited people
can join through a provider, which a passwordless installation needs.
