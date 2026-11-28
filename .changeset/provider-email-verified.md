---
"@avrik-ai/core-platform": patch
---

Security: a provider makes no account from an email address it hasn't verified. Before, the account was made and
waited for the address to be verified, already linked to the provider identity of whoever started it, so someone
could register a victim's address with a provider, sign in once, and gain the account when the victim later verified
the address. The person is now told to verify the address with the provider or sign up another way. Microsoft says an
address is verified only when the token carries `email_verified`, `verified_primary_email` or
`verified_secondary_email` (docs/auth.md).
