---
"@avrik-ai/core-platform": minor
---

Add the platform's data model and migrations to `@avrik-ai/core-platform/db`.

- Fifteen tables in the Postgres schema `core_platform`: users, orgs, org memberships, teams, team memberships, Apps,
  entitlements, cloud accounts, roles, policies, service accounts, role assignments, API keys, the audit log and the
  module registry. Integrity rules are enforced by the database itself.
- `migrateCorePlatform(db)` and `core-platform migrate`, with a lock against concurrent runs and a check that refuses
  to run against a database migrated by a newer version. `core-platform migrate status` reports pending migrations.
- `core-platform seed`, for development only, adds a demo org, App and admin user.
- `drizzle-orm` and `pg` are optional peer dependencies, needed only for `./db`.
- `docs/database.md` covers product setup, deploy order, read-only access for backend services and AWS Lambda.
