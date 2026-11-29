---
"@avrik-ai/core-platform": minor
---

Security: a module can declare a resource attribute `required: true`. A check on that resource type that leaves the
attribute out is denied, in the console and in Go and Python backends, and thrown as an `AuthzUsageError` outside
production. Before, calling code that left out `attributes` got past every Deny rule with a condition on them, such as
"deny where Environment is Production". The bundle backends read gains `requiredAttributes`, present only when a
module declares one. Tags have no such switch: pass a resource's tags on every check.
