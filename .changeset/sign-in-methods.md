---
"@avrik-ai/core-platform": minor
---

Each installation chooses its sign-in methods (docs/auth.md, "Sign-in methods"): `signIn: { methods }` in code, or
`CORE_PLATFORM_SIGN_IN_METHODS` and each provider's `CORE_PLATFORM_<PROVIDER>_*` settings, read with
`signInFromEnvironment()`, as the reference console does. Email and password can be turned off: the password routes
then answer "not found" and the screens offer only the providers. A chosen provider missing its credentials, an unknown
method or no method at all refuses startup in one line. `getSignInMethods(auth)` lists what's on.
