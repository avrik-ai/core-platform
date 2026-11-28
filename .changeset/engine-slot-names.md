---
"@avrik-ai/core-platform": patch
---

Security: after a set of policies fails to parse, the engine no longer gives the next set a slot another set still
uses. Before, that other set's checks could run against the wrong policies, for example ones without its Deny rules,
until it left the cache. No way to make stored policies fail to parse is known; this closes it in case one appears.
