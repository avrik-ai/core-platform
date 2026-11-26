---
"@avrik-ai/core-platform": minor
---

Moving between a key file and a cloud key service, either way (docs/security.md, section 7): `core-platform trust wrap
--database-url <url>` also prints every registered backend's bundle keys wrapped for the new key, and
`trust unwrap --out <file>` writes the installation key plain again. Nothing in the database changes.
