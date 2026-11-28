---
"@avrik-ai/core-platform": patch
---

Security: adding people to a team now follows the rule for assigning roles. Someone who can manage teams can add
members only to teams whose roles they hold themselves, unless they can grant anything. Before, a User Admin could add
themselves to a team that held Org Owner and get its access (docs/authz.md, section 3).
