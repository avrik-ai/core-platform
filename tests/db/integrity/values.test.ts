/** US4: storage rejects values outside their allowed set or limits (FR-008, data-model.md). */
import { describe, expect, it } from "vitest";

import { factories, outcome, PG, type Row } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";

const long = (length: number) => "a".repeat(length);

type Case = { table: string; column: string; bad: unknown[]; good: unknown[] };

describe("allowed values and limits", () => {
  const database = migratedDatabase();
  const make = factories(database);

  /** Builds a valid row for a table, with one column replaced. */
  async function attempt(table: string, column: string, value: unknown) {
    const { org, user } = await make.member();
    const app = await make.app(org.id);
    const serviceAccount = await make.serviceAccount(org.id);
    const role = await make.role(org.id);
    const valid: Record<string, () => Promise<Row>> = {
      users: () => make.user({ [column]: value }),
      orgs: () => make.org({ [column]: value }),
      org_members: async () => make.orgMember(org.id, (await make.user()).id, { [column]: value }),
      teams: () => make.team(org.id, { [column]: value }),
      apps: () => make.app(org.id, { [column]: value }),
      entitlements: () => make.entitlement(org.id, { [column]: value }),
      cloud_accounts: () => make.cloudAccount(org.id, { [column]: value }),
      service_accounts: () => make.serviceAccount(org.id, { [column]: value }),
      policies: () => make.policy(org.id, { [column]: value }),
      roles: () => make.role(org.id, { [column]: value }),
      role_assignments: () =>
        make.roleAssignment({
          org_id: org.id,
          role_id: role.id,
          principal_type: "user",
          user_id: user.id,
          [column]: value,
        }),
      api_keys: () => make.apiKey(org.id, serviceAccount.id, { app_id: app.id, [column]: value }),
      audit_log: () => make.audit({ [column]: value }),
      module_registry: () => make.module({ [column]: value }),
    };
    const build = valid[table];
    if (!build) throw new Error(`No valid row for ${table}`);
    return outcome(build());
  }

  const cases: Case[] = [
    {
      table: "users",
      column: "email",
      bad: ["a@", "no-at-sign", "@example.com", `${long(312)}@example.com`],
      good: ["a@b"],
    },
    { table: "users", column: "status", bad: ["deleted", "Active"], good: ["active", "suspended"] },
    { table: "users", column: "name", bad: ["", "   ", long(201), "tab\tname", "bell\u0007"], good: ["A", long(200)] },
    {
      table: "orgs",
      column: "slug",
      bad: ["Acme", "-acme", "acme-", "ac_me", "ac me", long(64)],
      good: ["a", "acme-1", long(63)],
    },
    { table: "orgs", column: "edition", bad: ["free"], good: ["oss", "pro", "enterprise"] },
    { table: "orgs", column: "name", bad: [""], good: ["Acme, Inc."] },
    { table: "org_members", column: "status", bad: ["removed"], good: ["invited", "active", "suspended"] },
    { table: "teams", column: "description", bad: [long(1001)], good: [long(1000), null] },
    { table: "teams", column: "name", bad: ["  "], good: ["Analysts"] },
    { table: "apps", column: "slug", bad: ["My App"], good: ["my-app"] },
    { table: "apps", column: "enabled_modules", bad: [{ insights: true }, '"insights"'], good: [[], ["insights"]] },
    { table: "apps", column: "module_config", bad: [[], '"x"'], good: [{}, { insights: { rowLimit: 5 } }] },
    { table: "apps", column: "description", bad: [long(1001)], good: [null] },
    {
      table: "entitlements",
      column: "module_id",
      bad: ["Insights", "1insights", "say_ql", long(64)],
      good: ["insights", "x"],
    },
    { table: "entitlements", column: "limits", bad: [[]], good: [{ seats: 5 }] },
    { table: "cloud_accounts", column: "provider", bad: ["oci", "AWS"], good: ["aws", "azure", "gcp"] },
    {
      table: "cloud_accounts",
      column: "status",
      bad: ["gone"],
      good: ["pending", "connected", "error", "disconnected"],
    },
    { table: "cloud_accounts", column: "external_id", bad: ["", long(257)], good: [long(256)] },
    { table: "cloud_accounts", column: "credential_ref", bad: ["", long(1001)], good: [long(1000)] },
    { table: "service_accounts", column: "status", bad: ["paused"], good: ["active", "disabled"] },
    { table: "policies", column: "kind", bad: ["dynamic"], good: ["static", "template"] },
    { table: "policies", column: "cedar_text", bad: ["", "   "], good: ["permit (principal, action, resource);"] },
    { table: "roles", column: "scope", bad: ["team"], good: ["org"] },
    { table: "roles", column: "name", bad: [long(101)], good: [long(100)] },
    { table: "role_assignments", column: "principal_type", bad: ["group"], good: ["user"] },
    { table: "api_keys", column: "key_prefix", bad: [long(7), long(33)], good: [`acp_${long(4)}`] },
    { table: "api_keys", column: "key_hash", bad: [long(31), long(513)], good: [`h${"b".repeat(31)}`] },
    { table: "api_keys", column: "name", bad: [""], good: ["Ingest"] },
    { table: "audit_log", column: "kind", bad: ["login"], good: ["admin_change", "authentication"] },
    { table: "audit_log", column: "actor_type", bad: ["robot"], good: ["system"] },
    { table: "audit_log", column: "action", bad: ["", long(201)], good: [long(200)] },
    { table: "audit_log", column: "source", bad: ["", long(101)], good: [long(100)] },
    { table: "audit_log", column: "actor_label", bad: [long(321)], good: [long(320), null] },
    { table: "audit_log", column: "resource_type", bad: [long(201)], good: [long(200)] },
    { table: "audit_log", column: "resource_id", bad: [long(201)], good: [long(200)] },
    { table: "audit_log", column: "determining_policies", bad: [{}], good: [[], ["p1"]] },
    { table: "audit_log", column: "details", bad: [[]], good: [{ before: "x" }] },
    {
      table: "module_registry",
      column: "version",
      bad: ["1.0", "v1.0.0", "latest"],
      good: ["1.0.0", "2.1.0-beta.1", "1.0.0+build.5"],
    },
    { table: "module_registry", column: "module_id", bad: ["Bad"], good: ["insights-pro"] },
    { table: "module_registry", column: "actions", bad: [{}], good: [["read"]] },
    { table: "module_registry", column: "resource_types", bad: [{}], good: [["DataSource"]] },
  ];

  it.each(cases.flatMap((c) => c.bad.map((value) => [c.table, c.column, value] as const)))(
    "%s.%s rejects %j",
    async (table, column, value) => {
      expect(await attempt(table, column, value)).toBe(PG.checkViolation);
    },
  );

  it.each(cases.flatMap((c) => c.good.map((value) => [c.table, c.column, value] as const)))(
    "%s.%s accepts %j",
    async (table, column, value) => {
      expect(await attempt(table, column, value)).toBe("ok");
    },
  );
});
