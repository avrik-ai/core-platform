---
"@avrik-ai/core-platform": minor
---

Security: sign-in and reset answers no longer show by their timing whether an address is registered.

- A removed or suspended person's sign-in does the work of a password check before it's refused.
- Reset and verification emails are sent after the response. A mail failure is logged instead of failing the request.
  On a platform that stops work once the response is sent, pass the new `background` auth option, such as
  `waitUntil`.
- The reference console and its image read `CORE_PLATFORM_IP_HEADERS` and `CORE_PLATFORM_TRUSTED_PROXIES`
  (`ipAddressFromEnvironment`), so per-source limits can use the address the proxy in front reports.
- An extension's sign-in provider can't set or switch off the rate limit of any path core-platform or Better Auth
  serves, such as the provider callbacks and backend tokens; before, only the password and email paths were refused.
  Its request hooks get copies of the request's body and query.
