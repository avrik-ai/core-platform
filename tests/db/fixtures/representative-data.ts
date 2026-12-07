/**
 * At least one row in every platform table and in both sample products, for the upgrade test (research R13).
 *
 * The inserts are raw SQL using only the columns each table had when it was first released, and they skip tables
 * that don't exist yet. Minor versions only add optional columns, so the same inserts must keep working against every
 * later version; the upgrade test runs them again after upgrading, as an application on the older version would.
 */

import { newId } from "../../../src/db/ids.ts";
import { joinedLater } from "../../../src/server/trust/registry.ts";
import type { TestDatabase } from "../helpers.ts";

/**
 * `requires` names other tables that must exist, for rows that only a later version accepts. `when` picks between two
 * versions of a table by whether it has a column.
 */
type Insert = {
  table: string;
  sql: string;
  values: () => unknown[];
  requires?: string[];
  when?: { column: string; exists: boolean };
};

function inserts(): Insert[] {
  const suffix = newId().slice(-12);
  const ids = {
    user: newId(),
    org: newId(),
    membership: newId(),
    team: newId(),
    app: newId(),
    cloudAccount: newId(),
    serviceAccount: newId(),
    serviceAccountKey: newId(),
    policy: newId(),
    role: newId(),
    appRole: newId(),
    scimToken: newId(),
    scimUser: newId(),
    scimGroup: newId(),
    permissionSet: newId(),
    permissionSetVersion: newId(),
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
    // Feature 003: authentication.
    {
      table: "core_platform.sessions",
      sql: `insert into core_platform.sessions (id, user_id, token, expires_at, ip_address, user_agent, active_org_id)
            values ($1, $2, $3, '2030-01-01T00:00:00Z', '192.0.2.1', 'Representative Browser', $4)`,
      values: () => [newId(), ids.user, `session-${suffix}`, ids.org],
    },
    {
      table: "core_platform.accounts",
      sql: `insert into core_platform.accounts (id, user_id, account_id, provider_id, password)
            values ($1, $2, $3, 'credential', 'scrypt-hash-placeholder')`,
      values: () => [newId(), ids.user, ids.user],
    },
    {
      table: "core_platform.verifications",
      sql: `insert into core_platform.verifications (id, identifier, value, expires_at)
            values ($1, $2, $3, '2030-01-01T00:00:00Z')`,
      values: () => [newId(), `reset-password:${suffix}`, ids.user],
    },
    {
      table: "core_platform.jwks",
      sql: "insert into core_platform.jwks (id, public_key, private_key, alg, crv) values ($1, '{}', 'encrypted', 'EdDSA', 'Ed25519')",
      values: () => [newId()],
    },
    {
      table: "core_platform.rate_limits",
      sql: "insert into core_platform.rate_limits (id, key, count, last_request) values ($1, $2, 1, 1700000000000)",
      values: () => [newId(), `192.0.2.1/sign-in/email/${suffix}`],
    },
    {
      table: "core_platform.sign_in_failures",
      sql: "insert into core_platform.sign_in_failures (account_key, failures, window_started_at) values ($1, 2, now())",
      values: () => [`hmac-${suffix}`],
    },
    // Migration 0021 took the single sign-on and SCIM tables out, and 0032 added new ones under the same names.
    {
      table: "core_platform.org_domains",
      when: { column: "sso_required", exists: false },
      sql: `insert into core_platform.org_domains (id, org_id, domain, verification_token, verified_at)
            values ($1, $2, $3, $4, now())`,
      values: () => [newId(), ids.org, `org-${suffix}.example.com`, `token-${suffix}-0000000000`],
    },
    {
      table: "core_platform.org_domains",
      when: { column: "sso_required", exists: true },
      sql: `insert into core_platform.org_domains (id, org_id, domain, verification_token, verified_at, sso_required)
            values ($1, $2, $3, $4, now(), true)`,
      values: () => [newId(), ids.org, `org-${suffix}.example.com`, `token-${suffix}-0000000000`],
    },
    {
      table: "core_platform.sso_providers",
      sql: `insert into core_platform.sso_providers (id, provider_id, org_id, issuer, domain, oidc_config, domain_verified)
            values ($1, $2, $3, 'https://idp.example.com', $4, '{"clientId":"x"}', true)`,
      values: () => [newId(), `idp-${suffix}`, ids.org, `org-${suffix}.example.com`],
    },
    {
      table: "core_platform.api_keys",
      requires: ["core_platform.sessions"],
      sql: `insert into core_platform.api_keys (id, org_id, user_id, name, key_prefix, key_hash, expires_at, created_with_sso)
            values ($1, $2, $3, 'My CLI', $4, $5, now() + interval '30 days', true)`,
      values: () => [newId(), ids.org, ids.user, `acp_p${suffix}`, `sha256:${newId()}${newId()}`],
    },
    {
      table: "core_platform.audit_log",
      requires: ["core_platform.sessions"],
      sql: `insert into core_platform.audit_log (id, org_id, kind, actor_type, actor_id, action, source)
            values ($1, $2, 'authentication', 'user', $3, 'platform:auth:sign-in', 'auth')`,
      values: () => [newId(), ids.org, ids.user],
    },
    // Feature 003: SCIM.
    {
      table: "core_platform.scim_tokens",
      sql: `insert into core_platform.scim_tokens (id, org_id, name, token_prefix, token_hash)
            values ($1, $2, 'Okta', $3, $4)`,
      values: () => [ids.scimToken, ids.org, `scim_${suffix.slice(0, 8)}`, `${newId()}${newId()}`.replaceAll("-", "")],
    },
    {
      table: "core_platform.scim_connection_bindings",
      sql: `insert into core_platform.scim_connection_bindings (id, connection_id, connection_key, provisioning_domain_id, created_at)
            values ($1, $2, $3, $4, now())`,
      values: () => [newId(), ids.scimToken, `binding-${suffix}`, ids.org],
    },
    {
      table: "core_platform.scim_subjects",
      sql: "insert into core_platform.scim_subjects (id, user_id, revision, created_at, updated_at) values ($1, $2, 1, now(), now())",
      values: () => [newId(), ids.user],
    },
    {
      table: "core_platform.scim_users",
      sql: `insert into core_platform.scim_users (id, connection_id, provisioning_domain_id, user_id, connection_user_key,
              user_name, user_name_key, primary_email, work_email_value_index, email_value_index, display_name,
              formatted_name, serialized_emails, active, order_key, created_at, updated_at)
            values ($1, $2, $3, $4, $5, 'rep', $6, 'rep@example.com', 'rep@example.com', 'rep@example.com', 'Rep',
              'Rep', '[]', true, $7, now(), now())`,
      values: () => [ids.scimUser, ids.scimToken, ids.org, ids.user, `cu-${suffix}`, `un-${suffix}`, `ou-${suffix}`],
    },
    {
      table: "core_platform.scim_groups",
      sql: `insert into core_platform.scim_groups (id, connection_id, provisioning_domain_id, display_name, display_name_key,
              order_key, created_at, updated_at)
            values ($1, $2, $3, 'Engineers', $4, $5, now(), now())`,
      values: () => [ids.scimGroup, ids.scimToken, ids.org, `dn-${suffix}`, `og-${suffix}`],
    },
    {
      table: "core_platform.scim_group_members",
      sql: `insert into core_platform.scim_group_members (id, connection_id, group_id, scim_user_id, membership_key, created_at)
            values ($1, $2, $3, $4, $5, now())`,
      values: () => [newId(), ids.scimToken, ids.scimGroup, ids.scimUser, `gm-${suffix}`],
    },
    {
      table: "core_platform.scim_projection_grants",
      sql: `insert into core_platform.scim_projection_grants (id, connection_id, provisioning_domain_id, scim_user_id, user_id,
              source_kind, source_id, role, grant_key, created_at, updated_at)
            values ($1, $2, $3, $4, $5, 'group', $6, 'member', $7, now(), now())`,
      values: () => [newId(), ids.scimToken, ids.org, ids.scimUser, ids.user, ids.scimGroup, `pg-${suffix}`],
    },
    {
      table: "core_platform.scim_identity_tombstones",
      sql: `insert into core_platform.scim_identity_tombstones (id, connection_id, provisioning_domain_id, external_id,
              external_id_key, user_id, profile, deleted_at)
            values ($1, $2, $3, 'gone', $4, $5, '{}', now())`,
      values: () => [newId(), ids.scimToken, ids.org, `tomb-${suffix}`, ids.user],
    },
    {
      table: "core_platform.teams",
      sql: "insert into core_platform.teams (id, org_id, name) values ($1, $2, 'Analysts')",
      values: () => [ids.team, ids.org],
    },
    {
      table: "core_platform.team_scim_links",
      sql: `insert into core_platform.team_scim_links (team_id, org_id, scim_token_id, scim_group_id)
            values ($1, $2, $3, $4)`,
      values: () => [ids.team, ids.org, ids.scimToken, ids.scimGroup],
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
      values: () => [ids.cloudAccount, ids.org, ids.app, suffix],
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
    // Feature 004: authorization.
    {
      table: "core_platform.permission_sets",
      sql: "insert into core_platform.permission_sets (id, org_id, kind, name) values ($1, $2, 'role', $3)",
      values: () => [ids.permissionSet, ids.org, `Read data sources ${suffix}`],
    },
    {
      table: "core_platform.permission_set_versions",
      sql: `insert into core_platform.permission_set_versions (id, permission_set_id, org_id, version, rules, summary, author_type)
            values ($1, $2, $3, 1, $4, 'Allow reading data sources everywhere this role is assigned.', 'system')`,
      values: () => [
        ids.permissionSetVersion,
        ids.permissionSet,
        ids.org,
        JSON.stringify([
          {
            effect: "allow",
            module: "insights",
            resourceType: "DataSource",
            actions: "all",
            scope: { kind: "assigned" },
            conditions: [],
          },
        ]),
      ],
    },
    {
      table: "core_platform.policies",
      sql: `insert into core_platform.policies (id, org_id, kind, cedar_text, permission_set_version_id, rule_index)
            values ($1, $2, 'static', $3, $4, 0)`,
      values: () => [
        newId(),
        ids.org,
        `permit (principal in platform::PermissionSet::"${ids.permissionSet}", action, resource);`,
        ids.permissionSetVersion,
      ],
      requires: ["core_platform.permission_set_versions"],
    },
    {
      table: "core_platform.role_permission_sets",
      sql: "insert into core_platform.role_permission_sets (role_id, permission_set_id, org_id) values ($1, $2, $3)",
      values: () => [ids.appRole, ids.permissionSet, ids.org],
    },
    {
      table: "core_platform.authz_versions",
      sql: "insert into core_platform.authz_versions (key, version) values ('builtins', 1) on conflict (key) do nothing",
      values: () => [],
    },
    {
      table: "core_platform.backend_credentials",
      sql: "insert into core_platform.backend_credentials (id, name, key_prefix, key_hash) values ($1, $2, $3, $4)",
      values: () => [newId(), `Compliance backend ${suffix}`, `acb_${suffix.slice(-8)}`, `sha256:${newId()}${newId()}`],
    },
    // Feature 005: orgs, users, teams and Apps.
    {
      table: "core_platform.invitations",
      sql: `insert into core_platform.invitations (id, org_id, email, email_key, invited_by, roles, token_hash, expires_at)
            values ($1, $2, $3, $3, $4, $5, $6, now() + interval '7 days')`,
      values: () => [
        newId(),
        ids.org,
        `invitee-${suffix}@example.com`,
        ids.user,
        JSON.stringify([{ roleId: ids.appRole, appId: ids.app }]),
        "0".repeat(48) +
          suffix
            .replace(/[^0-9a-f]/g, "0")
            .padStart(16, "0")
            .slice(-16),
      ],
    },
    {
      table: "core_platform.images",
      sql: `insert into core_platform.images (id, kind, user_id, content_type, bytes, sha256)
            values ($1, 'avatar', $2, 'image/png', $3, $4)`,
      values: () => [newId(), ids.user, Buffer.from([0x89, 0x50, 0x4e, 0x47]), "a".repeat(64)],
    },
    // Feature 006: cloud accounts.
    {
      table: "core_platform.cloud_connections",
      sql: `insert into core_platform.cloud_connections (id, org_id, account_id, provider, name, scope, app_ids,
              role_external_id, role_ref, status, expires_at, created_by, completed_at)
            values ($1, $2, $3, 'aws', 'Production', 'apps', $4, $5, $6, 'completed', now() + interval '7 days', $7, now())`,
      values: () => [
        newId(),
        ids.org,
        ids.cloudAccount,
        [ids.app],
        `avrik-${newId()
          .replace(/[^a-z2-7]/g, "a")
          .slice(0, 26)}`,
        "arn:aws:iam::111111111111:role/avrik-access",
        ids.user,
      ],
    },
    {
      table: "core_platform.cloud_account_apps",
      sql: "insert into core_platform.cloud_account_apps (account_id, app_id, org_id) values ($1, $2, $3)",
      values: () => [ids.cloudAccount, ids.app, ids.org],
    },
    {
      table: "core_platform.cloud_account_checks",
      sql: `insert into core_platform.cloud_account_checks (id, org_id, account_id, trigger, outcome, warnings, duration_ms)
            values ($1, $2, $3, 'test', 'ok', '[]', 120)`,
      values: () => [newId(), ids.org, ids.cloudAccount],
    },
    {
      table: "core_platform.api_keys",
      sql: `insert into core_platform.api_keys (id, org_id, service_account_id, app_id, name, key_prefix, key_hash)
            values ($1, $2, $3, $4, 'Ingest', $5, $6)`,
      values: () => [
        ids.serviceAccountKey,
        ids.org,
        ids.serviceAccount,
        ids.app,
        `acp_${suffix}`,
        `sha256:${newId()}${newId()}`,
      ],
    },
    {
      table: "core_platform.api_key_rate",
      sql: `insert into core_platform.api_key_rate (key_id, window_start, count) values ($1, date_trunc('minute', now()), 3)`,
      values: () => [ids.serviceAccountKey],
    },
    {
      table: "core_platform.api_key_refusals",
      sql: `insert into core_platform.api_key_refusals (key_id, hour, count) values ($1, date_trunc('hour', now()), 1)`,
      values: () => [ids.serviceAccountKey],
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
    // The audit log's chain (src/server/audit/segments.ts): one closed segment.
    {
      table: "core_platform.audit_segments",
      sql: `insert into core_platform.audit_segments (scope, number, first_at, last_at, last_id, records, chain)
            values ($1, 1, now(), now(), $2, '[]', 'c1.1.representative')`,
      values: () => [`org:${ids.org}`, newId()],
    },
    // What backends read and report (src/server/trust/publish.ts, inbox.ts).
    {
      table: "core_platform.backend_identities",
      sql: "insert into core_platform.backend_identities (id, name, public_key) values ($1, $2, $3)",
      values: () => [newId(), `backend-${suffix}`, `cpb1.${"A".repeat(43)}`],
    },
    {
      table: "core_platform.published_bundles",
      sql: `insert into core_platform.published_bundles (org_id, version, key_version, nonce, payload, signature, source)
            values ($1, 1, 1, 'nonce', 'payload', 'signature', 'source')`,
      values: () => [ids.org],
    },
    {
      table: "core_platform.published_keys",
      sql: `insert into core_platform.published_keys (id, version, key_version, jwks, signature)
            values (true, 1, 1, '{"keys":[]}', 'signature') on conflict (id) do nothing`,
      values: () => [],
    },
    {
      table: "core_platform.published_manifest",
      sql: `insert into core_platform.published_manifest (id, issued_at, expires_at, key_version, body, signature)
            values (true, now(), now(), 1, '{}', 'signature') on conflict (id) do nothing`,
      values: () => [],
    },
    {
      table: "core_platform.audit_inbox",
      sql: `insert into core_platform.audit_inbox (backend_id, stream, batch, kind, payload, previous, signature)
            values ($1, $2, 1, 'decisions', '[]', $3, 'signature')`,
      values: () => [newId(), newId(), "0".repeat(64)],
    },
    {
      table: "core_platform.inbox_streams",
      sql: "insert into core_platform.inbox_streams (backend_id, stream, last_batch, last_link) values ($1, $2, 1, $3)",
      values: () => [newId(), newId(), "0".repeat(64)],
    },
    // The protection's own records: one row, and a key version's check value (src/server/trust).
    {
      table: "core_platform.trust_meta",
      sql: "insert into core_platform.trust_meta (id) values (true) on conflict (id) do nothing",
      values: () => [],
    },
    {
      table: "core_platform.trust_keys",
      sql: `insert into core_platform.trust_keys (version, check_value, root_public)
            values ($1, 'representative-check', 'cpp1.0.representative') on conflict do nothing`,
      values: () => [999],
    },
  ];
}

async function existingColumns(database: TestDatabase): Promise<Set<string>> {
  const rows = await database.query<{ name: string }>(
    "select table_schema || '.' || table_name || '.' || column_name as name from information_schema.columns",
  );
  return new Set(rows.map((row) => row.name));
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
  const columns = await existingColumns(database);
  let count = 0;
  for (const insert of inserts()) {
    if (!tables.has(insert.table) || insert.requires?.some((table) => !tables.has(table))) continue;
    if (insert.when && columns.has(`${insert.table}.${insert.when.column}`) !== insert.when.exists) continue;
    // The platform's tables that joined the seal later take sealed records only once a console or `trust upgrade` has
    // brought them under it, which these rows' made-up trust records don't allow. They're written unsealed, as the
    // version before wrote them: this checks the schema, and the trust tests check sealing.
    if (joinedLater(insert.table.replace(/^core_platform\./, ""))) await database.tamper(insert.sql, insert.values());
    else await database.query(insert.sql, insert.values());
    count++;
  }
  return count;
}

export type RowSnapshot = Record<string, Record<string, unknown>[]>;

/** Every row of every platform and sample-product table, ordered by id. Migration history is left out. */
export async function snapshotRows(database: TestDatabase): Promise<RowSnapshot> {
  const tables = await database.query<{ name: string }>(`
    select table_schema || '.' || table_name as name from information_schema.tables
     where table_schema in ('core_platform', 'core_platform_handover', 'insights', 'compliance')
       and table_name not like '\\_\\_%'
     order by 1`);
  const snapshot: RowSnapshot = {};
  for (const { name } of tables) {
    snapshot[name] = (
      await database.query<{ row: Record<string, unknown> }>(
        // Not every table has an id (sign_in_failures is keyed by account), so order by the whole row.
        `select row_to_json(t) as row from ${name} t order by row_to_json(t)::text`,
      )
    ).map((result) => result.row);
  }
  return snapshot;
}
