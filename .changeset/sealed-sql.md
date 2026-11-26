---
"@avrik-ai/core-platform": minor
---

`withSealedSql(pool, run)` from `@avrik-ai/core-platform/server` runs SQL against core-platform's tables in one
transaction and seals what it writes with the installation key, for test fixtures and data fixes by an operator who
holds the key (docs/security.md, "Writing with SQL").
