---
"@avrik-ai/core-platform": patch
---

Security: on an installation that was protected before, `core-platform trust upgrade` refuses while any record has no
valid seal or any state key has no statement, and names them. Before, someone with owner access to the database could
clear the record of protection and add records with no seal; the upgrade then sealed them as the platform's own and
reported that nothing had changed. A console that finds the record missing now says so and points to
`core-platform trust verify`, not to the upgrade (docs/security.md, section 1).
