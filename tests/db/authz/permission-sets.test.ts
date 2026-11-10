/**
 * US4: permission sets and custom roles (004 task T042, FR-021, FR-022, FR-025, FR-026, FR-028).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { assignRole } from "../../../src/server/authz/admin.ts";
import {
  copyRole,
  createRole,
  getPermissionSet,
  listPermissionSets,
  listRoles,
  previewPermissionSet,
  removePermissionSet,
  removeRole,
  rollbackPermissionSet,
  savePermissionSet,
  updateRole,
} from "../../../src/server/authz/admin-sets.ts";
import { builtinId } from "../../../src/server/authz/builtins.ts";
import { createCorePlatformAuthz } from "../../../src/server/authz/create-authz.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";
import { outcome } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { asUser, builtInRole, createTestAuthz, demoRule, project, type TestAuthz, worlds } from "./helpers.ts";

describe("permission sets and custom roles", () => {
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
  const readSandbox = demoRule({ conditions: [{ kind: "attribute", name: "environment", values: ["sandbox"] }] });

  it("saves sets as versions with their own policies, and builds roles from them", async () => {
    const { owner, org, appA, member } = await ownerWorld();
    const set = await savePermissionSet(owner, {
      kind: "role",
      name: "Read sandbox projects",
      rules: [readSandbox],
      baseVersion: null,
    });
    expect(set.currentVersion).toBe(1);
    expect(set.version.summary).toContain("Allow: View projects");
    const role = await createRole(owner, { name: "Analyst", scope: "app", permissionSetIds: [set.id] });
    await assignRole(owner, {
      roleId: role.id,
      principal: { type: "user", id: String(member.id) },
      appId: String(appA.id),
    });
    const analyst = asUser(setup.authz, member, org.id);
    expect(await analyst.check("demo:project:read", project("p", appA.id, { environment: "sandbox" }))).toBe(true);
    expect(await analyst.check("demo:project:read", project("p", appA.id, { environment: "production" }))).toBe(false);

    const v2 = await savePermissionSet(owner, {
      id: set.id,
      kind: "role",
      name: "Read sandbox projects",
      rules: [demoRule()],
      baseVersion: 1,
    });
    expect(v2.currentVersion).toBe(2);
    expect(await analyst.check("demo:project:read", project("p", appA.id, { environment: "production" }))).toBe(true);
    const policies = await database().query<{ version: number; n: number }>(
      `select v.version, count(p.id)::int as n from core_platform.permission_set_versions v
         join core_platform.policies p on p.permission_set_version_id = v.id where v.permission_set_id = $1 group by v.version order by 1`,
      [set.id],
    );
    expect(policies).toEqual([
      { version: 1, n: 1 },
      { version: 2, n: 1 },
    ]);
    expect(JSON.stringify(v2)).not.toMatch(/permit \(|forbid \(/);
  });

  it("refuses a stale save (FR-025)", async () => {
    const { owner } = await ownerWorld();
    const set = await savePermissionSet(owner, {
      kind: "role",
      name: "Stale test",
      rules: [demoRule()],
      baseVersion: null,
    });
    await savePermissionSet(owner, {
      id: set.id,
      kind: "role",
      name: "Stale test",
      rules: [readSandbox],
      baseVersion: 1,
    });
    expect(
      await outcome(
        savePermissionSet(owner, { id: set.id, kind: "role", name: "Stale test", rules: [demoRule()], baseVersion: 1 }),
      ),
    ).toBe("stale");
  });

  it("rolls back as a new version with the earlier rules, both audited (FR-026)", async () => {
    const { owner, org } = await ownerWorld();
    const set = await savePermissionSet(owner, {
      kind: "role",
      name: "Rollback test",
      rules: [readSandbox],
      baseVersion: null,
    });
    await savePermissionSet(owner, {
      id: set.id,
      kind: "role",
      name: "Rollback test",
      rules: [demoRule({ actions: "all" })],
      baseVersion: 1,
    });
    const rolled = await rollbackPermissionSet(owner, { id: set.id, toVersion: 1, baseVersion: 2 });
    expect(rolled.currentVersion).toBe(3);
    expect(rolled.version.rolledBackFrom).toBe(1);
    expect(rolled.version.rules).toEqual([readSandbox]);
    expect((await getPermissionSet(owner, { id: set.id, version: 2 })).version.rules[0]?.actions).toBe("all");
    const actions = await database().query<{ action: string }>(
      "select action from core_platform.audit_log where org_id = $1 and kind = 'admin_change' and resource_id = $2 order by at, id",
      [org.id, set.id],
    );
    expect(actions.map((row) => row.action)).toEqual([
      "platform:permission-set:saved",
      "platform:permission-set:saved",
      "platform:permission-set:rolled-back",
    ]);
  });

  it("keeps built-ins unchangeable, and copies them (FR-021)", async () => {
    const { owner } = await ownerWorld();
    expect(await outcome(updateRole(owner, { id: builtInRole("demo:viewer"), name: "Mine" }))).toBe("invalid");
    expect(await outcome(removeRole(owner, { id: builtInRole("demo:viewer"), confirmAssignments: 0 }))).toBe("invalid");
    expect(
      await outcome(
        savePermissionSet(owner, {
          id: builtinId("set", "demo:viewer"),
          kind: "role",
          name: "Demo Viewer",
          rules: [demoRule()],
          baseVersion: 1,
        }),
      ),
    ).toBe("invalid");
    const copy = await copyRole(owner, { id: builtInRole("demo:viewer"), name: "Viewer copy" });
    expect(copy.builtIn).toBe(false);
    expect(copy.permissionSets.map((set) => set.id)).toEqual([builtinId("set", "demo:viewer")]);
    const roles = await listRoles(owner);
    expect(roles.find((role) => role.name === "Demo Viewer")?.builtIn).toBe(true);
    expect(roles.find((role) => role.name === "Viewer copy")?.builtIn).toBe(false);
  });

  it("removes an assigned custom role only with the matching count, auditing each assignment", async () => {
    const { owner, org, member, appA } = await ownerWorld();
    const set = await savePermissionSet(owner, {
      kind: "role",
      name: "Removal test",
      rules: [demoRule()],
      baseVersion: null,
    });
    const role = await createRole(owner, { name: "Temporary", scope: "app", permissionSetIds: [set.id] });
    await assignRole(owner, {
      roleId: role.id,
      principal: { type: "user", id: String(member.id) },
      appId: String(appA.id),
    });
    expect(await outcome(removeRole(owner, { id: role.id, confirmAssignments: 0 }))).toBe("stale");
    await removeRole(owner, { id: role.id, confirmAssignments: 1 });
    expect(await asUser(setup.authz, member, org.id).check("demo:project:read", project("p", appA.id))).toBe(false);
    const actions = await database().query<{ action: string }>(
      "select action from core_platform.audit_log where org_id = $1 and kind = 'admin_change' and resource_id = $2 order by at, id",
      [org.id, role.id],
    );
    expect(actions.map((row) => row.action)).toEqual([
      "platform:role:created",
      "platform:role:assigned",
      "platform:role:unassigned",
      "platform:role:removed",
    ]);
  });

  it("removes a set but keeps its versions and policies", async () => {
    const { owner } = await ownerWorld();
    const set = await savePermissionSet(owner, {
      kind: "role",
      name: "Removed set",
      rules: [demoRule()],
      baseVersion: null,
    });
    await removePermissionSet(owner, { id: set.id });
    expect((await listPermissionSets(owner)).some((row) => row.id === set.id)).toBe(false);
    const [kept] = await database().query(
      "select count(*)::int as n from core_platform.policies p join core_platform.permission_set_versions v on v.id = p.permission_set_version_id where v.permission_set_id = $1",
      [set.id],
    );
    expect(kept?.n).toBe(1);
  });

  it("marks a rule naming an action the module no longer declares, which stops matching", async () => {
    const { org, user, member, appA } = await ownerWorld();
    // A console whose module version still has an "archive" action saves a rule using it.
    const older = {
      ...demoModule,
      actions: {
        ...demoModule.actions,
        "demo:project:archive": {
          label: "Archive projects",
          description: "Archive.",
          resourceType: "Project",
          level: "write" as const,
        },
      },
    };
    const withArchive = createCorePlatformAuthz(setup.auth, { modules: [older] });
    const ownerThere = asUser(withArchive, user, org.id);
    const set = await savePermissionSet(ownerThere, {
      kind: "role",
      name: "Archivers",
      rules: [demoRule({ actions: ["demo:project:archive"] })],
      baseVersion: null,
    });
    const role = await createRole(ownerThere, { name: "Archiver", scope: "app", permissionSetIds: [set.id] });
    await assignRole(ownerThere, {
      roleId: role.id,
      principal: { type: "user", id: String(member.id) },
      appId: String(appA.id),
    });
    // This console's module no longer declares it: the rule is marked, and grants nothing here.
    const owner = asUser(setup.authz, user, org.id);
    expect((await getPermissionSet(owner, { id: set.id })).markers).toEqual([
      { ruleIndex: 0, reason: "Action no longer declared: demo:project:archive" },
    ]);
    expect(await asUser(setup.authz, member, org.id).check("demo:project:read", project("p", appA.id))).toBe(false);
    expect(
      (
        await previewPermissionSet(owner, {
          kind: "role",
          name: "New",
          rules: [demoRule({ actions: ["demo:project:archive"] })],
        })
      ).problems,
    ).toEqual(['Rule 1: "demo:project:archive" isn\'t an action Demo declares.']);
  });

  it("previews the summary, changes, impact, problems and warnings without saving", async () => {
    const { owner, org, member, appA, appB } = await ownerWorld();
    const set = await savePermissionSet(owner, {
      kind: "role",
      name: "Preview test",
      rules: [demoRule()],
      baseVersion: null,
    });
    const role = await createRole(owner, { name: "Previewed", scope: "app", permissionSetIds: [set.id] });
    const team = await make.team(org.id);
    await make.teamMember(team.id, org.id, member.id);
    await assignRole(owner, {
      roleId: role.id,
      principal: { type: "team", id: String(team.id) },
      appId: String(appA.id),
    });
    const preview = await previewPermissionSet(owner, {
      id: set.id,
      kind: "role",
      name: "Preview test",
      rules: [
        demoRule(),
        demoRule({ actions: ["demo:project:update"], scope: { kind: "apps", appIds: [String(appB.id)] } }),
      ],
    });
    expect(preview.summary).toHaveLength(2);
    expect(preview.changes.map((change) => change.kind)).toEqual(["added"]);
    expect(preview.affected).toEqual({
      roles: [{ id: role.id, name: "Previewed" }],
      users: 1,
      teams: 1,
      serviceAccounts: 0,
    });
    expect(preview.problems).toEqual([]);
    expect(preview.warnings).toEqual([expect.stringContaining("App Marketing")]);
    expect((await getPermissionSet(owner, { id: set.id })).currentVersion).toBe(1);
  });
});
