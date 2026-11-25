---
"@avrik-ai/core-platform": minor
---

Extensions can seal their own access records (docs/security.md, docs/editions.md): `defineExtension({ sealedTables })`
declares them, `sealedTableTriggersSql()` writes the triggers for the extension's own migration, and
`services.trust.verifies()` checks a row before the extension relies on it. A key provider passed as
`createConsole({ trust: { keys } })` is asked once, at startup.
