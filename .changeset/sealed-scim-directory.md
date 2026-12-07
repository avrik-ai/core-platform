---
"@avrik-ai/core-platform": minor
---

The console's copy of each SCIM directory is now sealed, like the platform's other records that grant access. A
person, group or group membership written, changed, removed or put back with SQL makes nobody a member and puts nobody on
a team, and raises a tamper alert. Extensions can seal a table per value of a column with the new `keyed` scope, and read
every record under a state key, checked together, with `trust.state()`. `core-platform trust verify` and `trust repair`
accept those keys, such as `scim-group:<id>`.

Upgrading: run `core-platform migrate`. On a protected installation whose SCIM tables already hold records, then run
`core-platform trust upgrade` once, which seals them as they are; a production console doesn't start until then. While
those tables are empty, the console seals them as it starts.
