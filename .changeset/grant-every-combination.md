---
"@avrik-ai/core-platform": patch
---

Security: the check that an admin grants only access they hold now covers every combination of a rule's condition
values, up to 2,000, and refuses a rule with more. Before, only the first 64 combinations were checked, so a rule with
enough condition values could grant access the admin didn't hold (docs/authz.md, section 3).
