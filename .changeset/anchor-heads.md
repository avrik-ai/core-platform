---
"@avrik-ai/core-platform": minor
---

Security: rollback detection no longer rests on each instance's own disk alone. The console writes **heads**, signed
records of every group's change counter and every audit scope's latest segment, at start and every five minutes: to
the log as `core-platform.head` JSON lines, to the file `CORE_PLATFORM_ANCHOR_FILE` names, and to a product's own
`trust.anchor` function. A console that starts with an anchor file reads it before serving, so an instance with an
empty disk still refuses a database put back from an older copy. `core-platform trust verify`, run with
`CORE_PLATFORM_ANCHOR_FILE` set to heads saved from anywhere, checks a database against them, and
`trust accept-restore` starts them again (docs/security.md, section 5).
