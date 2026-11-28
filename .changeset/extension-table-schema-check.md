---
"@avrik-ai/core-platform": minor
---

Security: a sealed extension table can declare a `schemaFingerprint`, the fingerprint of its triggers, rules, row
policies and column defaults as its migrations make them. While the table differs, the platform seals nothing written
to it, and a production console refuses to start. Before, only the platform's own schema was checked, so a trigger
added to an extension's sealed table could rewrite a record as the platform wrote it, and have it sealed.
`sealedTableFingerprint` computes the value, for an extension's own test.
