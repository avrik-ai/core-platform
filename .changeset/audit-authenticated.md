---
"@avrik-ai/core-platform": minor
---

Security: audit records are authenticated as they're written. Each record the platform writes carries a mark, an
HMAC under the installation key over its fields. Before, the audit chain covered whatever was in the table a minute
later, so a record added with SQL was chained as genuine: a forged `tamper-resolved` record cleared the console's
tamper notice, and a forged retention record excused removing records over a year old.

- The chain takes only records with a valid mark. One without is left out and raises a tamper alert.
- The tamper notice and `audit verify` read resolutions and retention runs only from records the platform wrote.
- The console verifies the audit chain's recent segments every hour, and raises an alert for a problem. Before, the
  chain was checked only when an operator ran `core-platform audit verify`.

Run `core-platform migrate`: it adds the `mac` column to `audit_log`. Records from before the upgrade have no mark and
are kept as they are. Finish a rolling upgrade within 15 minutes of the first upgraded console starting: after that,
a record written by an instance still on the earlier version is reported as not the platform's.
