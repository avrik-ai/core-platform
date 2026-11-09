/**
 * At least one row in every platform table and in both sample products, for the upgrade test (research R13).
 *
 * The inserts are raw SQL using only the columns each table had when it was first released, and they skip tables
 * that don't exist yet. Minor versions only add optional columns, so the same inserts must keep working against every
 * later version; the upgrade test runs them again after upgrading, as an application on the older version would.
 */
import { newId } from "../../../src/db/ids.ts";
import type { TestDatabase } from "../helpers.ts";

type Insert = { table: string; sql: string; values: () => unknown[] };

function inserts(): Insert[] {
  const suffix = newId().slice(-12);
  const ids = {
    user: newId(),
    org: newId(),
    membership: newId(),
    team: newId(),
    app: newId(),
    serviceAccount: newId(),
    policy: newId(),
    role: newId(),
    appRole: newId(),
  };
  return [
    {
      table: "core_platform.users",
      sql: "insert into core_platform.users (id, email, name) values ($1, $2, 'Representative User')",
      values: () => [ids.user, `user-${suffix}@example.com`],
    },
    {
      table: "core_platform.orgs",
      sql: "insert into core_platform.orgs (id, name, slug, edition) values ($1, 'Representative Org', $2, 'pro')",
      values: () => [ids.org, `org-${suffix}`],
    },
    {
      table: "core_platform.org_members",
      sql: "insert into core_platform.org_members (id, org_id, user_id) values ($1, $2, $3)",
      values: () => [ids.membership, ids.org, ids.user],
    },
    {
      table: "core_platform.teams",
      sql: "insert into core_platform.teams (id, org_id, name) values ($1, $2, 'Analysts')",
      values: () => [ids.team, ids.org],
    },
    {
      table: "core_platform.team_members",
      sql: "insert into core_platform.team_members (id, team_id, org_id, user_id) values ($1, $2, $3, $4)",
      values: () => [newId(), ids.team, ids.org, ids.user],
    },
    {
      table: "core_platform.apps",
      sql: `insert into core_platform.apps (id, org_id, name, slug, enabled_modules, module_config)
            values ($1, $2, 'Analytics', $3, '["insights"]', '{"insights": {"rowLimit": 1000}}')`,
      values: () => [ids.app, ids.org, `app-${suffix}`],
    },
    {
      table: "core_platform.entitlements",
      sql: `insert into core_platform.entitlements (id, org_id, module_id, limits, expires_at)
            values ($1, $2, 'insights', '{"seats": 10}', '2030-01-01T00:00:00Z')`,
      values: () => [newId(), ids.org],
    },
    {
      table: "core_platform.cloud_accounts",
      sql: `insert into core_platform.cloud_accounts (id, org_id, app_id, provider, external_id, name, credential_ref, status)
            values ($1, $2, $3, 'aws', $4, 'Production', 'arn:aws:secretsmanager:eu-west-1:000000000000:secret:x', 'connected')`,
      values: () => [newId(), ids.org, ids.app, suffix],
    },
    {
      table: "core_platform.service_accounts",
      sql: "insert into core_platform.service_accounts (id, org_id, name) values ($1, $2, 'Ingest agent')",
      values: () => [ids.serviceAccount, ids.org],
    },
    {
      table: "core_platform.policies",
      sql: `insert into core_platform.policies (id, org_id, kind, cedar_text)
            values ($1, $2, 'template', 'permit (principal == ?principal, action, resource in ?resource);')`,
      values: () => [ids.policy, ids.org],
    },
    {
      table: "core_platform.roles",
      sql: "insert into core_platform.roles (id, org_id, name, scope, template_id) values ($1, $2, $3, 'org', $4)",
      values: () => [ids.role, ids.org, `Admin ${suffix}`, ids.policy],
    },
    {
      table: "core_platform.roles",
      sql: "insert into core_platform.roles (id, org_id, name, scope) values ($1, $2, $3, 'app')",
      values: () => [ids.appRole, ids.org, `Analyst ${suffix}`],
    },
    {
      table: "core_platform.role_assignments",
      sql: `insert into core_platform.role_assignments (id, org_id, role_id, principal_type, user_id)
            values ($1, $2, $3, 'user', $4)`,
      values: () => [newId(), ids.org, ids.role, ids.user],
    },
    {
      table: "core_platform.role_assignments",
      sql: `insert into core_platform.role_assignments (id, org_id, role_id, principal_type, team_id, app_id)
            values ($1, $2, $3, 'team', $4, $5)`,
      values: () => [newId(), ids.org, ids.appRole, ids.team, ids.app],
    },
    {
      table: "core_platform.role_assignments",
      sql: `insert into core_platform.role_assignments (id, org_id, role_id, principal_type, service_account_id)
            values ($1, $2, $3, 'service_account', $4)`,
      values: () => [newId(), ids.org, ids.appRole, ids.serviceAccount],
    },
    {
      table: "core_platform.api_keys",
      sql: `insert into core_platform.api_keys (id, org_id, service_account_id, app_id, name, key_prefix, key_hash)
            values ($1, $2, $3, $4, 'Ingest', $5, $6)`,
      values: () => [newId(), ids.org, ids.serviceAccount, ids.app, `acp_${suffix}`, `sha256:${newId()}${newId()}`],
    },
    {
      table: "core_platform.audit_log",
      sql: `insert into core_platform.audit_log (id, org_id, app_id, kind, actor_type, actor_id, actor_label, action,
              resource_type, resource_id, decision, determining_policies, source)
            values ($1, $2, $3, 'authorization', 'user', $4, 'user@example.com', 'insights:datasource:read',
              'DataSource', 'ds-1', 'allow', $5, 'console')`,
      values: () => [newId(), ids.org, ids.app, ids.user, JSON.stringify([ids.policy])],
    },
    {
      table: "core_platform.audit_log",
      sql: `insert into core_platform.audit_log (id, kind, actor_type, action, source)
            values ($1, 'admin_change', 'system', 'platform:license:install', 'cli')`,
      values: () => [newId()],
    },
    {
      table: "core_platform.module_registry",
      sql: `insert into core_platform.module_registry (id, module_id, version, actions, resource_types)
            values ($1, $2, '1.4.0', '["read"]', '["DataSource"]')`,
      values: () => [newId(), `module-${suffix}`],
    },
    {
      table: "insights.data_sources",
      sql: "insert into insights.data_sources (id, app_id, name) values ($1, $2, 'Warehouse')",
      values: () => [newId(), ids.app],
    },
    {
      table: "compliance.findings",
      sql: "insert into compliance.findings (id, org_id, summary) values ($1, $2, 'Public bucket')",
      values: () => [newId(), ids.org],
    },
  ];
}

async function existingTables(database: TestDatabase): Promise<Set<string>> {
  const rows = await database.query<{ name: string }>(
    "select table_schema || '.' || table_name as name from information_schema.tables",
  );
  return new Set(rows.map((row) => row.name));
}

/** Inserts one set of representative rows into every table that exists. Returns how many rows it inserted. */
export async function loadRepresentativeData(database: TestDatabase): Promise<number> {
  const tables = await existingTables(database);
  let count = 0;
  for (const insert of inserts()) {
    if (!tables.has(insert.table)) continue;
    await database.query(insert.sql, insert.values());
    count++;
  }
  return count;
}

export type RowSnapshot = Record<string, Record<string, unknown>[]>;

/** Every row of every platform and sample-product table, ordered by id. Migration history is left out. */
export async function snapshotRows(database: TestDatabase): Promise<RowSnapshot> {
  const tables = await database.query<{ name: string }>(`
    select table_schema || '.' || table_name as name from information_schema.tables
     where table_schema in ('core_platform', 'insights', 'compliance') and table_name not like '\\_\\_%'
     order by 1`);
  const snapshot: RowSnapshot = {};
  for (const { name } of tables) {
    snapshot[name] = (
      await database.query<{ row: Record<string, unknown> }>(
        `select row_to_json(t) as row from ${name} t order by id::text`,
      )
    ).map((result) => result.row);
  }
  return snapshot;
}
