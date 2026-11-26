/**
 * US5: the simulator, effective permissions and explanations (004 task T052, FR-029 to FR-031, SC-006).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { assignRole } from "../../../src/server/authz/admin.ts";
import { createRole, savePermissionSet } from "../../../src/server/authz/admin-sets.ts";
import { createCorePlatformAuthz } from "../../../src/server/authz/create-authz.ts";
import { effectivePermissions, simulate } from "../../../src/server/authz/explain.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";
import { outcome } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  asUser,
  builtInRole,
  createTestAuthz,
  decisionRecords,
  demoRule,
  project,
  type TestAuthz,
  worlds,
} from "./helpers.ts";

describe("simulator and effective permissions", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestAuthz;
  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
  });

  async function ownerWorld() {
    const base = await world();
    await assign({ org: base.org.id, role: builtInRole("platform:org-owner"), user: base.user.id });
    const member = await make.user();
    await make.orgMember(base.org.id, member.id);
    return { ...base, owner: asUser(setup.authz, base.user, base.org.id), member };
  }

  it("matches the real check and names role, set, rule and holding", async () => {
    const { owner, org, appA, appB, member } = await ownerWorld();
    const team = await make.team(org.id, { name: "Analysts" });
    await make.teamMember(team.id, org.id, member.id);
    await assignRole(owner, {
      roleId: builtInRole("demo:editor"),
      principal: { type: "team", id: String(team.id) },
      appId: String(appA.id),
    });
    await savePermissionSet(owner, {
      kind: "guardrail",
      name: "No production deletes",
      rules: [
        demoRule({
          effect: "deny",
          actions: ["demo:project:delete"],
          conditions: [{ kind: "attribute", name: "environment", values: ["production"] }],
        }),
      ],
      guardrail: { apps: "all", exemptRoleIds: [] },
      baseVersion: null,
    });
    const real = asUser(setup.authz, member, org.id);
    const cases = [
      { action: "demo:project:update", resource: project("p", appA.id) },
      { action: "demo:project:update", resource: project("p", appB.id) },
      { action: "demo:document:delete", resource: { type: "demo::Document", id: "d", appId: String(appA.id) } },
    ];
    for (const entry of cases) {
      const explained = await simulate(owner, { principal: { type: "user", id: String(member.id) }, ...entry });
      expect(explained.decision === "allow").toBe(await real.check(entry.action, entry.resource));
    }
    const allowed = await simulate(owner, {
      principal: { type: "user", id: String(member.id) },
      action: "demo:project:update",
      resource: project("p", appA.id),
    });
    expect(allowed.reasons).toEqual([
      {
        kind: "rule",
        role: "Demo Editor",
        permissionSet: "Demo Editor",
        rule: expect.stringContaining("Allow:"),
        via: `via team Analysts, for App ${appA.name}`,
      },
    ]);
    const denied = await simulate(owner, {
      principal: { type: "user", id: String(member.id) },
      action: "demo:project:update",
      resource: project("p", appB.id),
    });
    expect(denied).toEqual({ decision: "deny", reasons: [] });
    // A team, simulated as a stand-in member.
    expect(
      (
        await simulate(owner, {
          principal: { type: "team", id: String(team.id) },
          action: "demo:project:update",
          resource: project("p", appA.id),
        })
      ).decision,
    ).toBe("allow");
  });

  it("names the guardrail that denied a request (US5 independent test)", async () => {
    const { owner, org, appA, member } = await ownerWorld();
    await assign({ org: org.id, role: builtInRole("demo:owner"), user: member.id });
    await savePermissionSet(owner, {
      kind: "guardrail",
      name: "No production deletes",
      rules: [
        demoRule({
          effect: "deny",
          actions: ["demo:project:delete"],
          conditions: [{ kind: "attribute", name: "environment", values: ["production"] }],
        }),
      ],
      guardrail: { apps: "all", exemptRoleIds: [] },
      baseVersion: null,
    });
    const result = await simulate(owner, {
      principal: { type: "user", id: String(member.id) },
      action: "demo:project:delete",
      resource: project("p", appA.id, { environment: "production" }),
    });
    expect(result.decision).toBe("deny");
    expect(result.reasons).toEqual([
      {
        kind: "guardrail",
        permissionSet: "No production deletes",
        rule: expect.stringContaining("Deny: Delete projects"),
      },
    ]);
  });

  it("shows a grid that agrees with real checks, including allowed on some", async () => {
    const { owner, org, appA, member } = await ownerWorld();
    const sandbox = await savePermissionSet(owner, {
      kind: "role",
      name: "Edit sandbox",
      rules: [
        demoRule({
          actions: ["demo:project:update"],
          conditions: [{ kind: "attribute", name: "environment", values: ["sandbox"] }],
        }),
      ],
      baseVersion: null,
    });
    const role = await createRole(owner, { name: "Sandbox editor", scope: "app", permissionSetIds: [sandbox.id] });
    await assignRole(owner, { roleId: role.id, principal: { type: "user", id: String(member.id) }, appId: null });
    await assignRole(owner, {
      roleId: builtInRole("demo:viewer"),
      principal: { type: "user", id: String(member.id) },
      appId: String(appA.id),
    });
    const grid = await effectivePermissions(owner, {
      principal: { type: "user", id: String(member.id) },
      appId: String(appA.id),
      module: "demo",
    });
    const state = (action: string) => grid.modules[0]?.actions.find((row) => row.action === action);
    expect(state("demo:project:read")?.state).toBe("allowed");
    expect(state("demo:project:update")?.state).toBe("some");
    expect(state("demo:project:update")?.limits?.[0]).toContain("Environment is Sandbox");
    expect(state("demo:project:delete")?.state).toBe("denied");
    const real = asUser(setup.authz, member, org.id);
    expect(await real.check("demo:project:read", project("x", appA.id))).toBe(true);
    expect(await real.check("demo:project:update", project("x", appA.id, { environment: "sandbox" }))).toBe(true);
    expect(await real.check("demo:project:update", project("x", appA.id, { environment: "production" }))).toBe(false);
    const orgGrid = await effectivePermissions(owner, {
      principal: { type: "user", id: String(member.id) },
      appId: null,
      module: "demo",
    });
    expect(orgGrid.modules[0]?.actions.find((row) => row.action === "demo:project:read")?.state).toBe("some");
  });

  it("keeps the names a decision had after a rename, and audits simulations as the admin", async () => {
    const { owner, org, user, appA, member } = await ownerWorld();
    const set = await savePermissionSet(owner, {
      kind: "role",
      name: "Original name",
      rules: [demoRule()],
      baseVersion: null,
    });
    const role = await createRole(owner, { name: "Original role", scope: "app", permissionSetIds: [set.id] });
    await assignRole(owner, { roleId: role.id, principal: { type: "user", id: String(member.id) }, appId: null });
    await asUser(setup.authz, member, org.id).check("demo:project:read", project("p", appA.id));
    await database().query("update core_platform.roles set name = 'Renamed role' where id = $1", [role.id]);
    const records = await decisionRecords(database, org.id);
    const decision = records.find(
      (record) => record.action === "demo:project:read" && record.actor_id === String(member.id),
    );
    expect(decision?.details.reasons).toEqual([
      expect.objectContaining({ role: "Original role", permissionSet: "Original name" }),
    ]);
    await simulate(owner, {
      principal: { type: "user", id: String(member.id) },
      action: "demo:project:read",
      resource: project("p", appA.id),
    });
    const simulatedRecord = (await decisionRecords(database, org.id)).at(-1);
    expect(simulatedRecord?.actor_id).toBe(String(user.id));
    expect(simulatedRecord?.details.simulated).toBe(true);
  });

  it("is not found without platform:policy:read", async () => {
    const { org, member, appA } = await ownerWorld();
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: member.id });
    const access = asUser(setup.authz, member, org.id);
    expect(
      await outcome(
        simulate(access, {
          principal: { type: "user", id: String(member.id) },
          action: "demo:project:read",
          resource: project("p", appA.id),
        }),
      ),
    ).toBe("not-found");
    expect(
      await outcome(effectivePermissions(access, { principal: { type: "user", id: String(member.id) }, appId: null })),
    ).toBe("not-found");
  });

  it("uses a module's describeResource for real resources, and reports unknown ids", async () => {
    const described = createCorePlatformAuthz(setup.auth, {
      modules: [
        {
          ...demoModule,
          describeResource: async ({ id }) =>
            id === "known"
              ? { type: "demo::Project", id, appId: knownApp, attributes: { environment: "production" } }
              : null,
        },
      ],
    });
    const { owner: _owner, org, user, appA, member } = await ownerWorld();
    knownApp = String(appA.id);
    await assign({ org: org.id, role: builtInRole("demo:owner"), user: member.id });
    const owner = asUser(described, user, org.id);
    await savePermissionSet(owner, {
      kind: "guardrail",
      name: "No production deletes",
      rules: [
        demoRule({
          effect: "deny",
          actions: ["demo:project:delete"],
          conditions: [{ kind: "attribute", name: "environment", values: ["production"] }],
        }),
      ],
      guardrail: { apps: "all", exemptRoleIds: [] },
      baseVersion: null,
    });
    const ref = { type: "demo::Project", id: "known", appId: String(appA.id) };
    expect(
      (
        await simulate(owner, {
          principal: { type: "user", id: String(member.id) },
          action: "demo:project:delete",
          resource: ref,
        })
      ).decision,
    ).toBe("deny");
    expect(
      await outcome(
        simulate(owner, {
          principal: { type: "user", id: String(member.id) },
          action: "demo:project:delete",
          resource: { ...ref, id: "unknown" },
        }),
      ),
    ).toBe("not-found");
  });
});

let knownApp = "";
