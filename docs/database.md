# Using the platform's database

The platform keeps its data in one Postgres schema, `core_platform`, which only `@avrik-ai/core-platform` migrates.
Each product keeps its own data in its own schema and refers to platform records with foreign keys. This guide covers
what a product needs to do, how to run migrations, how backend services read platform data, and how the schema
changes between versions.

Postgres 16, 17 and 18 are supported.

The example Notes module in [examples/modules/notes](../examples/modules/notes) follows every rule here. Its own schema
is `notes`.

## 1. A product's own schema and migrations

Declare your own schema, and point drizzle-kit only at it:

```ts
// drizzle.config.ts in the product repository
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./src/db/migrations",
  schemaFilter: ["notes"],
  migrations: { schema: "notes", table: "__notes_migrations" },
});
```

- `schemaFilter` limits drizzle-kit to your schema, so it never proposes changes to platform tables.
- The migrations table lives in your own schema, so your history never mixes with the platform's. Pass the same
  schema and table to Drizzle's migrator (`migrationsSchema` and `migrationsTable`), as
  [examples/modules/notes/migrate.ts](../examples/modules/notes/migrate.ts) does.
- Never define tables in `core_platform`, and never add columns to platform tables.
- **Change the first statement of your first migration** from `CREATE SCHEMA "notes";` to
  `CREATE SCHEMA IF NOT EXISTS "notes";`. Drizzle's migrator creates the migrations schema before it runs your
  migrations, so the generated statement would fail with `schema "notes" already exists`.

## 2. Referring to platform records

Import the platform's tables and reference them:

```ts
import { apps, orgs } from "@avrik-ai/core-platform/db";
import { pgSchema, text, uuid } from "drizzle-orm/pg-core";

export const notes = pgSchema("notes");

export const notebooks = notes.table("notebooks", {
  id: uuid("id").primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => orgs.id),
  appId: uuid("app_id")
    .notNull()
    .references(() => apps.id),
  name: text("name").notNull(),
});
```

- **Leave `onDelete` at its default.** Orgs, Apps, teams, users and service accounts are marked as removed instead of
  being deleted, and deleting one that something refers to fails. Your references always resolve.
- **Exclude removed records** in your queries with `notRemoved(apps)` from `@avrik-ai/core-platform/db`. It works on
  `orgs`, `apps`, `teams`, `users` and `serviceAccounts`. What your own rows do while their App is removed is up to
  you.
- **Per-App settings** for your module go in `apps.module_config[<your module id>]`, validated by your module's own
  schema. Don't add platform columns.
- **Every id is a UUIDv7.** Use `newId()` from `@avrik-ai/core-platform/db` when you insert platform records.

## 3. Deploying

Run these, in this order, as a deployment or one-off task:

1. `core-platform migrate`
2. Your product's migrations
3. The new application version

Never run migrations when an application starts. Many instances starting together would race, and the platform's
migration lock would make them wait on each other.

```bash
DATABASE_URL=postgres://... pnpm exec core-platform migrate
```

Encrypt the connection unless the database is on the same host or a private network that only your services are on:
add `sslmode=verify-full` to `DATABASE_URL`, which also checks that the server is the one its certificate names.
Sessions, password hashes and every access record cross this connection. A production console that uses
`corePlatformPoolOptions` warns once at start when the address is a full host name with no `sslmode`. On the server,
refuse plain connections too (`hostssl` lines in `pg_hba.conf`, or your provider's "require SSL" setting).

After an upgrade from a version before 0.1.0 that had single sign-on and provisioning connected, `migrate` warns while the
schema `core_platform_handover` exists. It holds those versions' tables, with connection secrets and provisioning token
hashes, and nothing uses it. Connect the orgs again ([identity-providers.md](identity-providers.md)), then back the schema
up and drop it.

The command takes these options:

| Option | Default | Meaning |
| --- | --- | --- |
| `--database-url <url>` | `DATABASE_URL` | The database to migrate |
| `--lock-timeout <seconds>` | 60 | How long to wait while another migration run holds the lock |
| `--ddl-lock-timeout <seconds>` | 10 | How long each statement waits for a table lock. 0 waits as long as it takes |

| Exit code | Meaning |
| --- | --- |
| 0 | Migrated, or already up to date |
| 1 | A migration failed. Nothing was changed |
| 2 | Usage error, such as no database URL |
| 3 | The database was migrated by a newer platform version. Nothing was changed |
| 4 | Another migration run is still in progress. Nothing was changed |
| 5 | `migrate status` only: migrations are pending |

`core-platform migrate status` lists applied and pending migrations without changing anything.

**Locks.** A whole run is one transaction. Each statement waits at most 10 seconds for a table lock, such as one a long
query holds. Then the run fails with exit code 1, nothing changes, and running it again when the database is quieter
goes through. Waiting longer would hold up every query on that table behind the migration. `--ddl-lock-timeout
<seconds>` (`ddlLockTimeoutMs` in code) changes the wait.

**Large audit logs.** Building an index blocks writes to its table until the run commits, and every authorization
check writes an audit record. Upgrading an installation with millions of audit records from a version before
migration 0016 runs two such builds on `audit_log`, in migrations 0016 and 0017:

- Build 0017's first, without blocking: `CREATE INDEX CONCURRENTLY IF NOT EXISTS audit_log_items_gin ON
  core_platform.audit_log USING gin ((details -> 'items') jsonb_path_ops) WHERE details ? 'items'`. The migration then
  skips it.
- 0016's `audit_log_org_app_at_idx` can't be built first, because that migration doesn't skip an existing index. Run
  the upgrade in a quiet period. `core-platform migrate status` shows whether 0016 is pending.

Migration 0020 builds one more. It's partial and starts empty, but the build reads the whole table. Upgrading from a
version before 0020, build it first, without blocking. The migration then skips both statements:

```sql
ALTER TABLE core_platform.audit_log ADD COLUMN IF NOT EXISTS module text;
CREATE INDEX CONCURRENTLY IF NOT EXISTS audit_log_org_module_at_idx ON core_platform.audit_log
  (org_id, module, at DESC, id DESC) WHERE module IS NOT NULL;
```

New platform migrations can't add such a build without saying how large installations avoid it. This repository's
`pnpm check` refuses an index on an existing table unless it's marked with a `-- locks: <reason>` comment.

**Calling it from code.** `migrateCorePlatform(db)` from `@avrik-ai/core-platform/db` does the same thing, and
`corePlatformMigrationStatus(db)` reports what `migrate status` reports. Failures are `CorePlatformMigrationError`,
whose `code` is `MIGRATION_FAILED`, `DATABASE_NEWER` or `LOCK_TIMEOUT`.

- **TypeScript source**: the package ships TypeScript source, and Node won't run TypeScript inside `node_modules`. A
  deploy script must run through a TypeScript runner such as `tsx`, or through a bundler. For a plain Node deploy
  step, use the CLI.
- **Bundles**: inside a bundle, pass `migrationsFolder` pointing at
  `node_modules/@avrik-ai/core-platform/src/db/migrations`, because the module can no longer find its own folder.
- **Connections**: pass a pool that allows at least 2 connections, or a single `pg.Client`. The migration lock holds
  one connection while the migrations run on another.

## 4. Read-only access for Go and Python services

Backend services read platform data, and never change it. Run this once per database, as a database administrator.
Replace `core_platform_migrator` with the role that runs `core-platform migrate`:

```sql
CREATE ROLE core_platform_reader NOLOGIN;
GRANT USAGE ON SCHEMA core_platform TO core_platform_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA core_platform TO core_platform_reader;
ALTER DEFAULT PRIVILEGES FOR ROLE core_platform_migrator IN SCHEMA core_platform
  GRANT SELECT ON TABLES TO core_platform_reader;

CREATE ROLE notes_api LOGIN PASSWORD '...' IN ROLE core_platform_reader;
```

- The last statement creates one service's login role; `notes_api` stands for its name. Create one login role per
  service, each `IN ROLE core_platform_reader`, with its own password.
- `ALTER DEFAULT PRIVILEGES` covers tables that later platform migrations add, as long as the role you name there is
  the one that runs the migrations.
- Platform migrations don't create roles, because roles belong to the whole database server, not to
  `core_platform`.
- Services with this role can't write anything in `core_platform`, including audit records. They don't need this
  role for authorization at all: the Go and Python SDKs use the narrower role below.
- **The role reads every platform table**, the sign-in tables included. Give its login roles only to services you
  trust with that data, and keep their passwords in a secret store.

### Platform backends

A Go or Python backend that authorizes with the SDKs reads what the console publishes for it, and reports its
decisions and module events through the audit inbox ([authz.md](authz.md), "Backends and the database"). It needs
nothing else, so give it a role that can do nothing else:

```sql
CREATE ROLE core_platform_backend NOLOGIN;
GRANT USAGE ON SCHEMA core_platform TO core_platform_backend;
GRANT SELECT ON core_platform.published_manifest, core_platform.published_bundles, core_platform.published_keys
  TO core_platform_backend;
GRANT INSERT ON core_platform.audit_inbox TO core_platform_backend;

CREATE ROLE notes_backend LOGIN PASSWORD '...' IN ROLE core_platform_backend;
```

- **What it reads is encrypted and signed.** Bundles are encrypted with the bundle read key the backend was given,
  and everything is signed with the installation's publishing key, which the backend checks against the root public
  value it pins. Someone who can write these tables can't make a backend grant anything: a changed byte, a replaced
  key or an older version is refused, and the backend denies.
- **What it writes is signed too.** The console takes a batch from the inbox only when it's signed by a registered,
  active backend and follows that backend's last batch; anything else raises a tamper alert.
- **It can't read anything else**, so a backend that's compromised learns no passwords, keys or other orgs' records
  beyond the bundles it was meant to read.

### What the schema holds

| Area | Tables |
| --- | --- |
| Orgs, users, teams and Apps | `orgs`, `users`, `org_members`, `teams`, `team_members`, `apps`, `invitations`, `images` |
| Sign-in | `sessions`, `accounts`, `verifications`, `jwks`, `rate_limits`, `sign_in_failures`, `sign_in_requirements` |
| Authorization | `roles`, `role_assignments`, `policies`, `permission_sets`, `permission_set_versions`, `role_permission_sets`, `authz_versions`, `backend_credentials` |
| Backends | `backend_identities`, `published_manifest`, `published_bundles`, `published_keys`, `audit_inbox`, `inbox_streams` |
| Extensions | `sealed_extension_tables` |
| Modules and licensing | `module_registry`, `entitlements`, `installation`, `licenses`, `module_seats`, `license_notices` |
| Cloud accounts | `cloud_accounts`, `cloud_account_apps`, `cloud_connections`, `cloud_account_checks` |
| Service accounts, keys and audit | `service_accounts`, `api_keys`, `api_key_rate`, `api_key_refusals`, `audit_log`, `installation_settings` |

Some things to know when you read them:

- **Cloud accounts**: `cloud_connections` holds each connection attempt and how an account is reached, and
  `cloud_account_apps` the Apps an account is available to. An account's `scope` is `org` (available to the whole
  org) or `apps` (only the Apps listed there). `cloud_accounts.app_id` is deprecated and always NULL for new accounts.
  No cloud credential is stored anywhere ([cloud.md](cloud.md)).
- **Licensing**: `installation` holds the installation's id in one row, which a trigger keeps unchanged. `licenses` has
  one row per license key, the org's or, with a null `org_id`, the installation's. Its other columns are copied from
  the key's verified claims for listing; the platform verifies `key` itself again whenever it uses it. `module_seats`
  holds a paid module's seats by org, module and user, and a seat goes with its holder's membership
  ([licensing.md](licensing.md)).
- **Entitlements**: `limits` holds only `seats` and `apps`, each a positive integer. `grace_days` and `read_only_days`
  are 0 to 365, or null for the defaults of 14 and 30.
- **Apps**: `apps.modules_enabled_at` records when each module was turned on, and orders Apps when an App limit is
  lowered.
- **Orgs**: `orgs.accent_color` is `null` or a lowercase `#rrggbb`, used when the console's brand allows org
  customization.
- **Role assignments** are unique per org, so one person can hold a built-in role in several orgs.
- **Append-only records**: generated policies, permission set versions and audit records are never changed. Built-in
  roles change only through the platform's built-in sync.
- **Authorization snapshots**: triggers on entitlements, licenses and seats bump the version in `authz_versions`, so
  the console and backends reload the org's rules. The installation's license key reloads every org. An entitlement
  expiring needs no bump, because the check compares the expiry with the clock.

## 5. Connections and AWS Lambda

Start a console's pool from the recommended settings, and watch it for errors:

```ts
import { corePlatformPoolOptions, watchPool } from "@avrik-ai/core-platform/db";
import pg from "pg";

const pool = watchPool(new pg.Pool(corePlatformPoolOptions(process.env.DATABASE_URL!)));
```

- **Timeouts**: a request waits at most 5 seconds for a connection. Postgres cancels a statement after 60 seconds, and
  ends a session left idle in a transaction after 60 seconds. Unused connections close after 30 seconds. Override any
  of them, and `max` (10), as the second argument.
- **`watchPool`** handles errors on idle connections, such as a failover, and logs them; the pool replaces the
  connection. Without a listener, node-postgres's error ends the Node process. Pass your own logger as the second
  argument.
- **RDS Proxy**: use node-postgres (`drizzle-orm/node-postgres`) with a pool of `max: 1` per Lambda instance, and let
  the proxy share connections.
- **Aurora Data API**: use `drizzle-orm/aws-data-api/pg`. The table definitions are the same.
- **Migrations**: never run them from Lambda. Run them from your deployment pipeline with node-postgres.

## 6. How the schema changes

The `core_platform` schema is public contract, versioned with the package.

- **Minor versions only add**: new tables, new optional columns, new indexes, new allowed values. Your code keeps
  working without changes.
- **Major versions** carry anything that removes, renames or tightens: dropping a column or table, renaming, changing a
  type, or making an existing column required. Each such change ships in steps, so no step loses data:
  1. **Expand**: add the new shape alongside the old.
  2. **Backfill**: copy existing data into it.
  3. **Switch**: read and write only the new shape.
  4. **Contract**: remove the old shape, in a later major version.

  Each one comes with migration notes in the changelog.
- **Shipped migrations never change.** A fix is always a new migration. This repository's `pnpm check` enforces this,
  rejects schema changes without a migration, and rejects destructive SQL unless the pending changeset is major.
- **Rolling back** means a new forward migration, or restoring a backup. Migrations only move forward.

## 7. Service account keys and the audit log

- **Service accounts** may belong to one App (`service_accounts.app_id`, fixed once set). Triggers keep an App's
  service account's keys and role assignments in that App, whoever writes them.
- **Keys** record who created them, and a service account key that does must expire within a year of its creation
  (the check `api_keys_service_account_expiry`). Rows that record no creator, from older versions, are left as they
  were. A rotated key points to its replacement with `replaced_by_id` ([keys.md](keys.md)).
- **Request limits** use `api_key_rate` (the current minute per key) and `api_key_refusals` (refusals per hour). The
  daily `checkExpiringKeys` deletes rows older than two days.
- **Audit records stay append-only.** A trigger refuses every update and truncation, and every delete except the
  retention process's. That process calls `core_platform.remove_expired_audit`, a function that runs as the role
  that owns the tables. It removes only records older than the period stored for their org, or for the
  installation, and never one less than 365 days old. A role that doesn't own the audit log can't delete from it any
  other way: the `core_platform.audit_retention` setting opens the trigger only for the owner. Retention periods are in `orgs.audit_retention_days` and the single-row
  `installation_settings` ([audit.md](audit.md)).
- **List-page filters** use a GIN index on `audit_log.details -> 'items'`. Migration 0017 creates it with a plain
  `CREATE INDEX`, which locks writes to `audit_log` while it builds. On a large installation, build it first (section
  3, "Large audit logs").

## 8. Roles for a protected installation

The platform's records are sealed against changes made directly in the database ([security.md](security.md)), but
the fewer people and services that can change them, the better. A layout that keeps them apart:

| Role | Can | Used by |
| --- | --- | --- |
| An owner role | Own the `core_platform` tables, and change their schema | `core-platform migrate`, as a one-off task |
| A runtime role | `SELECT`, `INSERT`, `UPDATE` and `DELETE` on the tables, and `EXECUTE` on `remove_expired_audit`, nothing else | The console, and operator CLI commands other than `migrate` |
| `core_platform_reader` | `SELECT` only (section 4) | Services that only read |
| People | `SELECT` only, through their own logins | Support and investigations |

```sql
CREATE ROLE core_platform_console LOGIN PASSWORD '...';
GRANT USAGE ON SCHEMA core_platform TO core_platform_console;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA core_platform TO core_platform_console;
ALTER DEFAULT PRIVILEGES FOR ROLE core_platform_migrator IN SCHEMA core_platform
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO core_platform_console;
GRANT EXECUTE ON FUNCTION core_platform.remove_expired_audit(uuid, timestamptz, integer) TO core_platform_console;
```

- **A role that doesn't own the tables can't turn the triggers off** or change the schema. Keep the owner role for
  migrations.
- **Some triggers stand aside on a setting, which any role can set.** The platform sets `core_platform.trust`,
  `core_platform.trust_bypass`, `core_platform.builtin_sync` and `core_platform.policy_encryption` for its own
  transactions, and a runtime role can set them with SQL too. Those triggers catch mistakes; they aren't the
  protection. A record written that way has no valid seal, so it's refused when read and its group is locked
  ([security.md](security.md)). The audit log is the exception: its trigger opens only for the owner role.
- **The console says when it isn't set up this way.** In production it warns once at start when its role is a
  superuser or owns the tables, and `core-platform trust status` says the same of the role it runs as. The compose
  files in this repository and the product starter run everything as one role, to start with one command: split the
  roles before production.
- **Without the grant, the daily retention run fails** with "permission denied for function", and removes nothing.
- **Turn on the database's activity logging** (such as `pgaudit`, or your provider's equivalent), so a change made
  outside the platform leaves a trace there too.
- **Keep the installation key out of the database and its backups**, and out of reach of the roles that can read
  it. Someone who holds both can bypass every protection.
