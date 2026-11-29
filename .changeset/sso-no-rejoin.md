---
"@avrik-ai/core-platform": patch
---

Security: signing in through an extension's provider, such as single sign-on, no longer brings back someone whose
membership ended. Before, a person an admin removed, who left, or whose directory deactivated them became a member
again at their next sign-in, because the identity provider still let them in. `memberships.join` now returns
`{ joined: false, former: true }` for them; an invitation, or their directory adding them again, brings them back.
