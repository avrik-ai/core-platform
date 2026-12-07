/**
 * Each test file gets its own database, so files run in parallel without sharing state (research R12).
 */
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, inject } from "vitest";

import { sealTouched, trustedDatabase } from "../../src/server/trust/database";
import { parseKeyring } from "../../src/server/trust/keys";
import { createTrustRuntime, type TrustRuntime } from "../../src/server/trust/runtime";
import { TOUCHED_TABLE_SQL } from "../../src/server/trust/triggers";
import { TEST_MASTER_KEY } from "../fixtures/trust/test-key";
import { randomBytes } from "node:crypto";

/** The trust runtime every database test uses, with the fixed test key. */
export const testTrust: TrustRuntime = createTrustRuntime({
  keys: { id: "test", load: async () => parseKeyring(TEST_MASTER_KEY, "the test key") },
});

export type TestDatabase = {
  name: string;
  url: string;
  pool: pg.Pool;
  db: NodePgDatabase & { $client: pg.Pool };
  /**
   * Runs SQL and returns its rows. It runs as the platform does, so the sealed rows it writes are sealed, as if a
   * platform service had written them. To change data the way an attacker would, use `tamper`.
   */
  query: <Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ) => Promise<Row[]>;
  /**
   * Runs SQL as someone with database access but not the installation key: nothing it writes is sealed. With
   * `triggersOff`, as the table owner turning every trigger off, so the database's own rules don't stop it either.
   */
  tamper: <Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
    options?: { triggersOff?: boolean },
  ) => Promise<Row[]>;
};

async function inTransaction<T>(pool: pg.Pool, action: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await action(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Runs SQL in a platform transaction, sealing what it writes. */
export function sealedQuery(pool: pg.Pool, runtime: TrustRuntime = testTrust) {
  return async <Row extends Record<string, unknown>>(text: string, values?: unknown[]): Promise<Row[]> => {
    const keys = await runtime.keys();
    return inTransaction(pool, async (client) => {
      await client.query("select set_config('core_platform.trust', 'on', true)");
      await client.query(TOUCHED_TABLE_SQL);
      const result = await client.query(text, values);
      await sealTouched(drizzle(client) as never, keys);
      return result.rows as Row[];
    });
  };
}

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
    db: trustedDatabase(drizzle(pool) as never, testTrust) as unknown as TestDatabase["db"],
    query: sealedQuery(pool),
    tamper: async (text, values, options = {}) =>
      inTransaction(pool, async (client) => {
        await client.query("select set_config('core_platform.trust_bypass', 'on', true)");
        if (options.triggersOff) await client.query("set local session_replication_role = replica");
        return (await client.query(text, values)).rows;
      }),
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
  "audit_inbox",
  "audit_log",
  "audit_segments",
  "authz_versions",
  "backend_credentials",
  "backend_identities",
  "cloud_account_apps",
  "cloud_account_checks",
  "cloud_accounts",
  "cloud_connections",
  "entitlements",
  "images",
  "inbox_streams",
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
  "published_bundles",
  "published_keys",
  "published_manifest",
  "rate_limits",
  "role_assignments",
  "role_permission_sets",
  "roles",
  "scim_connection_bindings",
  "scim_group_members",
  "scim_groups",
  "scim_identity_tombstones",
  "scim_projection_grants",
  "scim_request_counts",
  "scim_subjects",
  "scim_tokens",
  "scim_users",
  "sealed_extension_tables",
  "service_accounts",
  "sessions",
  "sign_in_failures",
  "sign_in_requirements",
  "sso_providers",
  "team_members",
  "team_scim_links",
  "teams",
  "trust_keys",
  "trust_meta",
  "users",
  "verifications",
] as const;

/** Every schema object outside core_platform and Postgres's own schemas, to prove FR-024. */
export async function objectsOutsideCorePlatform(database: TestDatabase): Promise<string[]> {
  const rows = await database.query<{ object: string }>(`
    select n.nspname || '.' || c.relname || ' (' || c.relkind::text || ')' as object
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname not in ('core_platform', 'pg_catalog', 'information_schema', 'pg_toast')
       and n.nspname not like 'pg_temp_%' and n.nspname not like 'pg_toast_temp_%'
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
