/**
 * Each test file gets its own database, so files run in parallel without sharing state (research R12).
 */
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, inject } from "vitest";

import { randomBytes } from "node:crypto";

export type TestDatabase = {
  name: string;
  url: string;
  pool: pg.Pool;
  db: NodePgDatabase & { $client: pg.Pool };
  /** Runs SQL and returns its rows. */
  query: <Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ) => Promise<Row[]>;
};

export function adminUrl(): string {
  return inject("adminUrl");
}

export function databaseUrl(name: string): string {
  const url = new URL(adminUrl());
  url.pathname = `/${name}`;
  return url.toString();
}

export async function withAdmin<T>(action: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrl() });
  await client.connect();
  try {
    return await action(client);
  } finally {
    await client.end();
  }
}

export function connect(name: string): TestDatabase {
  const url = databaseUrl(name);
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  return {
    name,
    url,
    pool,
    db: drizzle(pool),
    query: async (text, values) => (await pool.query(text, values)).rows,
  };
}

export async function createDatabase(template?: string): Promise<TestDatabase> {
  const name = `test_${randomBytes(6).toString("hex")}`;
  await withAdmin((client) => client.query(`CREATE DATABASE ${name}${template ? ` TEMPLATE ${template}` : ""}`));
  return connect(name);
}

export async function dropDatabase(database: TestDatabase) {
  await database.pool.end();
  await withAdmin((client) => client.query(`DROP DATABASE IF EXISTS ${database.name} WITH (FORCE)`));
}

/** An empty database for this test file, dropped after it. */
export function emptyDatabase(): () => TestDatabase {
  let database: TestDatabase | undefined;
  beforeAll(async () => {
    database = await createDatabase();
  });
  afterAll(async () => {
    if (database) await dropDatabase(database);
  });
  return () => {
    if (!database) throw new Error("The test database isn't ready yet; use it inside a test or hook.");
    return database;
  };
}

/** A database at the current platform version for this test file, dropped after it. */
export function migratedDatabase(): () => TestDatabase {
  let database: TestDatabase | undefined;
  beforeAll(async () => {
    database = await createDatabase(inject("templateDatabase"));
  });
  afterAll(async () => {
    if (database) await dropDatabase(database);
  });
  return () => {
    if (!database) throw new Error("The test database isn't ready yet; use it inside a test or hook.");
    return database;
  };
}

export const PLATFORM_TABLES = [
  "accounts",
  "api_key_rate",
  "api_key_refusals",
  "api_keys",
  "apps",
  "audit_log",
  "authz_versions",
  "backend_credentials",
  "cloud_account_apps",
  "cloud_account_checks",
  "cloud_accounts",
  "cloud_connections",
  "entitlements",
  "images",
  "installation",
  "installation_settings",
  "invitations",
  "jwks",
  "license_notices",
  "licenses",
  "module_registry",
  "module_seats",
  "org_domains",
  "org_members",
  "orgs",
  "permission_set_versions",
  "permission_sets",
  "policies",
  "rate_limits",
  "role_assignments",
  "role_permission_sets",
  "roles",
  "scim_connection_bindings",
  "scim_group_members",
  "scim_groups",
  "scim_identity_tombstones",
  "scim_projection_grants",
  "scim_subjects",
  "scim_tokens",
  "scim_users",
  "service_accounts",
  "sessions",
  "sign_in_failures",
  "sso_providers",
  "team_members",
  "team_scim_links",
  "teams",
  "users",
  "verifications",
] as const;

/** Every schema object outside core_platform and Postgres's own schemas, to prove FR-024. */
export async function objectsOutsideCorePlatform(database: TestDatabase): Promise<string[]> {
  const rows = await database.query<{ object: string }>(`
    select n.nspname || '.' || c.relname || ' (' || c.relkind::text || ')' as object
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname not in ('core_platform', 'pg_catalog', 'information_schema', 'pg_toast')
    union all
    select 'schema ' || nspname from pg_namespace
     where nspname not in ('core_platform', 'pg_catalog', 'information_schema', 'pg_toast', 'public')
       and nspname not like 'pg_temp_%' and nspname not like 'pg_toast_temp_%'
    union all
    select 'function ' || n.nspname || '.' || p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname not in ('core_platform', 'pg_catalog', 'information_schema')
    order by 1`);
  return rows.map((row) => row.object);
}

/** A description of every column, constraint, index and trigger in core_platform, for comparing schemas. */
export async function schemaFingerprint(database: TestDatabase): Promise<string[]> {
  const rows = await database.query<{ item: string }>(`
    select 'column ' || table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable
           || ' ' || coalesce(column_default, '') as item
      from information_schema.columns where table_schema = 'core_platform'
    union all
    select 'constraint ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid)
      from pg_constraint where connamespace = 'core_platform'::regnamespace
    union all
    select 'index ' || indexdef from pg_indexes where schemaname = 'core_platform'
    union all
    select 'trigger ' || tgrelid::regclass || ' ' || tgname from pg_trigger
     where not tgisinternal and tgrelid::regclass::text like 'core_platform.%'
    order by 1`);
  return rows.map((row) => row.item);
}
