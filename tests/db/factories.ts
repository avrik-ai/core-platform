/**
 * Valid rows for the integrity tests, written with plain SQL so that Postgres, not Drizzle or TypeScript, is what
 * accepts or rejects each write.
 */
import { newId } from "../../src/db/ids.ts";
import type { TestDatabase } from "./helpers.ts";

export type Row = Record<string, unknown>;

/** Postgres error codes the integrity tests expect. */
export const PG = {
  uniqueViolation: "23505",
  foreignKeyViolation: "23503",
  checkViolation: "23514",
  restrictViolation: "23001",
  notNullViolation: "23502",
} as const;

let counter = 0;
const unique = (prefix: string) => `${prefix}-${process.pid}-${++counter}`;

export function insertSql(table: string, row: Row) {
  const columns = Object.keys(row);
  const values = Object.values(row).map((value) =>
    value !== null && typeof value === "object" && !(value instanceof Date) ? JSON.stringify(value) : value,
  );
  return {
    text: `insert into core_platform.${table} (${columns.join(", ")}) values (${columns.map((_, index) => `$${index + 1}`).join(", ")}) returning *`,
    values,
  };
}

export function factories(database: () => TestDatabase) {
  async function insert(table: string, row: Row): Promise<Row> {
    const { text, values } = insertSql(table, row);
    const [inserted] = await database().query(text, values);
    if (!inserted) throw new Error(`Nothing inserted into ${table}`);
    return inserted;
  }

  const make = {
    insert,
    user: (row: Row = {}) =>
      insert("users", { id: newId(), email: `${unique("user")}@example.com`, name: "Test User", ...row }),
    org: (row: Row = {}) => insert("orgs", { id: newId(), name: "Test Org", slug: unique("org"), ...row }),
    orgMember: (orgId: unknown, userId: unknown, row: Row = {}) =>
      insert("org_members", { id: newId(), org_id: orgId, user_id: userId, ...row }),
    team: (orgId: unknown, row: Row = {}) =>
      insert("teams", { id: newId(), org_id: orgId, name: unique("Team"), ...row }),
    teamMember: (teamId: unknown, orgId: unknown, userId: unknown) =>
      insert("team_members", { id: newId(), team_id: teamId, org_id: orgId, user_id: userId }),
    // The sample module is on, as in an App created through the screens (feature 005's enablement gate).
    app: (orgId: unknown, row: Row = {}) =>
      insert("apps", {
        id: newId(),
        org_id: orgId,
        name: "Test App",
        slug: unique("app"),
        enabled_modules: ["demo"],
        ...row,
      }),
    entitlement: (orgId: unknown, row: Row = {}) =>
      insert("entitlements", { id: newId(), org_id: orgId, module_id: unique("module"), ...row }),
    cloudAccount: (orgId: unknown, row: Row = {}) =>
      insert("cloud_accounts", {
        id: newId(),
        org_id: orgId,
        provider: "aws",
        external_id: unique("account"),
        name: unique("Production"),
        credential_ref: "secret://cloud/production",
        ...row,
      }),
    serviceAccount: (orgId: unknown, row: Row = {}) =>
      insert("service_accounts", { id: newId(), org_id: orgId, name: unique("Agent"), ...row }),
    policy: (orgId: unknown, row: Row = {}) =>
      insert("policies", {
        id: newId(),
        org_id: orgId,
        kind: "static",
        cedar_text: "permit (principal, action, resource);",
        ...row,
      }),
    role: (orgId: unknown, row: Row = {}) =>
      insert("roles", { id: newId(), org_id: orgId, name: unique("Role"), scope: "org", ...row }),
    roleAssignment: (row: Row) => insert("role_assignments", { id: newId(), ...row }),
    apiKey: (orgId: unknown, serviceAccountId: unknown, row: Row = {}) =>
      insert("api_keys", {
        id: newId(),
        org_id: orgId,
        service_account_id: serviceAccountId,
        name: unique("Ingest"),
        key_prefix: `acp_${newId().slice(-10)}`,
        key_hash: `hash:${newId()}${newId()}`,
        // Service account keys expire within a year (feature 008, FR-004).
        ...(serviceAccountId ? { expires_at: new Date(Date.now() + 30 * 86_400_000) } : {}),
        ...row,
      }),
    audit: (row: Row = {}) =>
      insert("audit_log", {
        id: newId(),
        kind: "admin_change",
        actor_type: "system",
        action: "platform:test",
        source: "test",
        ...row,
      }),
    module: (row: Row = {}) =>
      insert("module_registry", { id: newId(), module_id: unique("module"), version: "1.0.0", ...row }),

    /** An org with a member user, the shape most rules need. */
    async member() {
      const org = await make.org();
      const user = await make.user();
      await make.orgMember(org.id, user.id);
      return { org, user };
    },
  };
  return make;
}

/** Resolves to the Postgres error code a write fails with, or "ok". */
export async function outcome(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
    throw error;
  }
}
