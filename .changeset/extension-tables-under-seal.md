---
"@avrik-ai/core-platform": minor
---

Security: an extension's sealed tables can join an installation that's already protected. The extension's migrate
command calls the new `sealExtensionTables`, which seals the records each table holds, counts them in their
statements and records the table in the new `sealed_extension_tables`. From then on a record of that table with no
valid seal is never sealed as it is. `trust verify`, `repair` and `rotate` check these tables without loading the
extension, from the columns the record holds. A production console refuses to start while a declared table isn't
under seal, and the platform writes nothing to one. A sealed table can name the property that holds its org with
`orgProperty`. Run `core-platform migrate` for the new table.
