---
"@avrik-ai/core-platform": minor
---

Permission rules can carry conditions with no extension and no license (docs/authz.md): an attribute is one of some
values, a tag is one of some values, or only resources the person created. They compile to the same Cedar as before,
so stored rules and the Go and Python authorizers are unchanged. A stored condition that no longer fits its resource
type now fails closed. Extensions can no longer add condition kinds: `RuleKind` and `defineExtension({ ruleKinds })`
are gone, and an extension that declares them is refused.
