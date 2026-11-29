---
"@avrik-ai/core-platform": patch
---

Security: the sealing trigger records only what the platform itself wrote. Before, a trigger, a column default or a
rule that someone added to a table outside `core_platform` could write an access record during one of the platform's
changes, and the platform sealed it as its own. Now a write to a sealed table made by a trigger or function outside
`core_platform` is refused, and nothing is sealed while a table outside `core_platform` has a rewrite rule. A foreign
key's own action and the platform's trigger functions work as before. The refusal names an extension's table by its
own schema. Run `core-platform migrate`; this adds a platform migration that replaces the trigger function.
