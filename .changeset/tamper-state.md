---
"@avrik-ai/core-platform": minor
---

Deleted, restored and rolled-back records are caught (docs/security.md).

- A person's records must be the current ones of their group: an earlier password put back with SQL, seal and all,
  doesn't sign in, and the group refuses sign-in until it's repaired.
- Each console instance remembers, on its own disk, the change counters it has seen (`seen.json` in
  `CORE_PLATFORM_STATE_DIR`, by default the key file's folder). A database put back from an older copy is refused until
  the operator runs `core-platform trust accept-restore --by <name> --yes`.
- An org whose records don't verify shows a locked screen on every page, naming the operator's command, instead of
  "not found".
- `core-platform trust repair <state key> --by <name> --remove|--accept --yes` deletes or accepts the records that
  fail, signs the group again, and records the repair and the resolved alerts in the audit log.
