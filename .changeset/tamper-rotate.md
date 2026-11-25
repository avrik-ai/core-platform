---
"@avrik-ai/core-platform": minor
---

`core-platform trust rotate` moves the installation to a new key version (docs/security.md): add the new key to every
keyring, keeping the old one, then run it. Each group's records and its statement move together, so everything keeps
working while it runs; passwords move at their owners' next sign-in, and a record that doesn't verify stays where it
is. `core-platform trust status` shows how many records each version still seals.
