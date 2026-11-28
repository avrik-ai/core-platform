---
"@avrik-ai/core-platform": patch
---

Security: the sign-in screens follow a sign-in provider's address only when it is an http or https address, or a path
on this site. An address from an extension's sign-in provider that was something else, such as a `javascript:` address,
would have run on the console's own site, and a link with `?sso=` started it without a click.
