/**
 * Helpers for the authorization integration tests (004 task T004): an authz instance on a migrated test database,
 * Access objects for any principal, built-in role assignments, and fault injection.
 */
import { newId } from "../../../src/db/ids.ts";
import type { RequestIdentity } from "../../../src/server/auth/identity.ts";
import { type Access, createAccess } from "../../../src/server/authz/access.ts";
import { auditFaults } from "../../../src/server/authz/audit.ts";
import { builtinId } from "../../../src/server/authz/builtins.ts";
import { compileRule } from "../../../src/server/authz/compiler.ts";
import { type CorePlatformAuthz, createCorePlatformAuthz } from "../../../src/server/authz/create-authz.ts";
import type { ModuleAuthorization, ResourceRef } from "../../../src/server/authz/declarations.ts";
import { engineFaults } from "../../../src/server/authz/engine.ts";
import { authzInternalsOf } from "../../../src/server/authz/internals.ts";
import type { PermissionRule } from "../../../src/server/authz/rules.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";
import type { Extension } from "../../../src/server/extensions/types.ts";
import { testKindsExtension } from "../../extensions/test-extension.ts";
import { createTestAuth, type TestAuth } from "../auth/helpers.ts";
import { factories } from "../factories.ts";
import type { TestDatabase } from "../helpers.ts";

export type TestAuthz = TestAuth & { authz: CorePlatformAuthz };

export function createTestAuthz(
  database: TestDatabase,
  options: { modules?: ModuleAuthorization[]; extensions?: readonly Extension[] } = {},
): TestAuthz {
  // Feature 012: the test condition kinds, which the authorization tests' rules use.
  const setup = createTestAuth(database, { extensions: options.extensions ?? [testKindsExtension] });
  const authz = createCorePlatformAuthz(setup.auth, { modules: options.modules ?? [demoModule] });
  return { ...setup, authz };
}

export const internals = (authz: CorePlatformAuthz) => authzInternalsOf(authz);

export type IdentityOptions = { appId?: string | null; credentialAppId?: string | null; via?: RequestIdentity["via"] };

export function userIdentity(
  user: Record<string, unknown>,
  orgId: unknown,
  options: IdentityOptions = {},
): RequestIdentity {
  return {
    principal: {
      type: "user",
      userId: String(user.id),
      email: String(user.email ?? "user@example.com"),
      name: String(user.name ?? "User"),
    },
    orgId: String(orgId),
    appId: options.credentialAppId ?? null,
    via: options.via ?? "session",
  };
}

export function serviceAccountIdentity(
  account: Record<string, unknown>,
  orgId: unknown,
  options: IdentityOptions = {},
): RequestIdentity {
  return {
    principal: { type: "service_account", serviceAccountId: String(account.id), name: String(account.name ?? "Agent") },
    orgId: String(orgId),
    appId: options.credentialAppId ?? null,
    via: options.via ?? "api_key",
  };
}

/** An Access for a user, as a session in this org, optionally inside an App or with an App-limited credential. */
export function asUser(
  authz: CorePlatformAuthz,
  user: Record<string, unknown>,
  orgId: unknown,
  options: IdentityOptions = {},
): Access {
  return createAccess(internals(authz), userIdentity(user, orgId, options), { appId: options.appId ?? null });
}

export function asServiceAccount(
  authz: CorePlatformAuthz,
  account: Record<string, unknown>,
  orgId: unknown,
  options: IdentityOptions = {},
): Access {
  return createAccess(internals(authz), serviceAccountIdentity(account, orgId, options), {
    appId: options.appId ?? null,
  });
}

/** A built-in role's id, such as builtInRole("demo:editor") or builtInRole("platform:org-owner"). */
export const builtInRole = (key: string) => builtinId("role", key);

/** The org's data the tests build on: two Apps, a member and a service account. */
export function worlds(database: () => TestDatabase) {
  const make = factories(database);
  return {
    make,
    async world() {
      const { org, user } = await make.member();
      const appA = await make.app(org.id, { name: "Sales" });
      const appB = await make.app(org.id, { name: "Marketing" });
      return { org, user, appA, appB };
    },
    /** Assigns a built-in or custom role directly in storage. */
    assign(row: {
      org: unknown;
      role: string;
      user?: unknown;
      team?: unknown;
      serviceAccount?: unknown;
      app?: unknown;
    }) {
      const principalType = row.user ? "user" : row.team ? "team" : "service_account";
      return make.roleAssignment({
        org_id: row.org,
        role_id: row.role,
        principal_type: principalType,
        ...(row.user ? { user_id: row.user } : {}),
        ...(row.team ? { team_id: row.team } : {}),
        ...(row.serviceAccount ? { service_account_id: row.serviceAccount } : {}),
        ...(row.app ? { app_id: row.app } : {}),
      });
    },
  };
}

/** A demo project reference. */
export const project = (
  id: string,
  appId: unknown,
  extra: { environment?: string; createdBy?: unknown } = {},
): ResourceRef => {
  const attributes: Record<string, string> = {};
  if (extra.environment) attributes.environment = extra.environment;
  return {
    type: "demo::Project",
    id,
    appId: String(appId),
    attributes,
    ...(extra.createdBy ? { createdBy: String(extra.createdBy) } : {}),
  };
};

export function failNextAuditInsert(count = 1) {
  auditFaults.failNext = count;
}

export function failEngine(count = 1) {
  engineFaults.failNext = count;
}

export function failSnapshot(authz: CorePlatformAuthz, count = 1) {
  internals(authz).faults.failSnapshot = count;
}

export async function decisionRecords(database: () => TestDatabase, orgId: unknown) {
  return database().query<{
    action: string;
    decision: string;
    resource_type: string | null;
    resource_id: string | null;
    determining_policies: string[];
    details: Record<string, unknown>;
    actor_id: string | null;
    source: string;
  }>(
    `select action, decision, resource_type, resource_id, determining_policies, details, actor_id, source
       from core_platform.audit_log where org_id = $1 and kind = 'authorization' order by at, id`,
    [orgId],
  );
}

/**
 * Stores a custom permission set (and, for role sets, a role including it) directly, with compiled policies. The
 * builder's own functions (US4) do the same with validation; enforcement tests need sets before those exist.
 */
export async function storeSet(
  database: () => TestDatabase,
  authz: CorePlatformAuthz,
  orgId: unknown,
  set: {
    kind?: "role" | "guardrail";
    rules: PermissionRule[];
    apps?: "all" | string[];
    exemptRoleIds?: string[];
    name?: string;
  },
): Promise<{ setId: string; roleId: string | null; policyIds: string[] }> {
  const { definition } = internals(authz);
  const kind = set.kind ?? "role";
  const setId = newId();
  const versionId = newId();
  const name = set.name ?? `Set ${setId.slice(-8)}`;
  const guardrail = kind === "guardrail" ? { apps: set.apps ?? "all", exemptRoleIds: set.exemptRoleIds ?? [] } : null;
  await database().query("insert into core_platform.permission_sets (id, org_id, kind, name) values ($1, $2, $3, $4)", [
    setId,
    orgId,
    kind,
    name,
  ]);
  await database().query(
    `insert into core_platform.permission_set_versions (id, permission_set_id, org_id, version, rules, guardrail, summary, author_type)
     values ($1, $2, $3, 1, $4, $5, 'Test set.', 'system')`,
    [versionId, setId, orgId, JSON.stringify(set.rules), guardrail ? JSON.stringify(guardrail) : null],
  );
  const policyIds: string[] = [];
  for (const [index, rule] of set.rules.entries()) {
    const id = newId();
    policyIds.push(id);
    const text =
      kind === "role"
        ? compileRule(definition, rule, { kind: "role", setId })
        : compileRule(definition, rule, {
            kind: "guardrail",
            setId,
            orgId: String(orgId),
            guardrail: guardrail as never,
          });
    await database().query(
      "insert into core_platform.policies (id, org_id, kind, cedar_text, permission_set_version_id, rule_index) values ($1, $2, 'static', $3, $4, $5)",
      [id, orgId, text, versionId, index],
    );
  }
  let roleId: string | null = null;
  if (kind === "role") {
    roleId = newId();
    await database().query("insert into core_platform.roles (id, org_id, name, scope) values ($1, $2, $3, 'app')", [
      roleId,
      orgId,
      `Role ${name}`,
    ]);
    await database().query(
      "insert into core_platform.role_permission_sets (role_id, permission_set_id, org_id) values ($1, $2, $3)",
      [roleId, setId, orgId],
    );
  }
  return { setId, roleId, policyIds };
}

export const demoRule = (overrides: Partial<PermissionRule> = {}): PermissionRule => ({
  effect: "allow",
  module: "demo",
  resourceType: "Project",
  actions: ["demo:project:read"],
  scope: { kind: "assigned" },
  conditions: [],
  ...overrides,
});
