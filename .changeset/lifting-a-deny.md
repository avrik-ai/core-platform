---
"@avrik-ai/core-platform": patch
---

Security: taking a Deny rule away is now checked as granting what it withheld. An admin can unassign or remove a role
with Deny rules, take such a permission set out of a role, rewrite or remove the set, or remove someone from a team
that holds it, only where they could grant the same access themselves. Before, an admin held back by a Deny could
unassign their own Deny role (docs/authz.md, section 3).
