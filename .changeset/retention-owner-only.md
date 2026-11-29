---
"@avrik-ai/core-platform": minor
---

Security: audit records past their retention period are removed by a database function,
`core_platform.remove_expired_audit`, that runs as the role that owns the tables and keeps to each org's stored
period. Before, any role could set `core_platform.audit_retention` and delete every record over a year old.

Run `core-platform migrate`. If the console connects as a role that doesn't own the tables, grant it the function, or
the daily retention run fails and removes nothing:

```sql
GRANT EXECUTE ON FUNCTION core_platform.remove_expired_audit(uuid, timestamptz, integer) TO core_platform_console;
```

`docs/database.md` now says which triggers stand aside on a setting any role can set, and that seals, not those
triggers, are the protection.
