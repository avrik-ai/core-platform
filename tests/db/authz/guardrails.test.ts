/**
 * Guardrails (004 task T043, FR-007, FR-007a, FR-021a, FR-027): deny everyone in their scope, exempt chosen roles only
 * where those are assigned, exemptions only by Org Owners, and no guardrail can lock the org out.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { assignRole } from "../../../src/server/authz/admin.ts";
import { createRole, savePermissionSet } from "../../../src/server/authz/admin-sets.ts";
import { outcome } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { asUser, builtInRole, createTestAuthz, demoRule, project, type TestAuthz, worlds } from "./helpers.ts";

describe("guardrails", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestAuthz;
  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
  });

  const noProdDeletes = demoRule({
    effect: "deny",
    actions: ["demo:project:delete"],
    conditions: [{ kind: "attribute", name: "environment", values: ["production"] }],
  });

  async function ownerWorld() {
    const base = await world();
    await assign({ org: base.org.id, role: builtInRole("platform:org-owner"), user: base.user.id });
    const member = async () => {
      const row = await make.user();
      await make.orgMember(base.org.id, row.id);
      return row;
    };
    return { ...base, owner: asUser(setup.authz, base.user, base.org.id), member };
  }

  it("denies even an Org Owner (US4 scenario 4)", async () => {
    const { owner, appA } = await ownerWorld();
    expect(await owner.check("demo:project:delete", project("p", appA.id, { environment: "production" }))).toBe(true);
    await savePermissionSet(owner, {
      kind: "guardrail",
      name: "No production deletes",
      rules: [noProdDeletes],
      guardrail: { apps: "all", exemptRoleIds: [] },
      baseVersion: null,
    });
    expect(await owner.check("demo:project:delete", project("p", appA.id, { environment: "production" }))).toBe(false);
    expect(await owner.check("demo:project:delete", project("p", appA.id, { environment: "sandbox" }))).toBe(true);
  });

  it("exempts a role only where it's assigned, and only an Org Owner changes exemptions (FR-007a)", async () => {
    const { owner, org, appA, appB, member } = await ownerWorld();
    const dbaSet = await savePermissionSet(owner, {
      kind: "role",
      name: "Delete projects",
      rules: [demoRule({ actions: ["demo:project:delete"] })],
      baseVersion: null,
    });
    const dba = await createRole(owner, { name: "Database Admin", scope: "app", permissionSetIds: [dbaSet.id] });
    const person = await member();
    await assignRole(owner, {
      roleId: dba.id,
      principal: { type: "user", id: String(person.id) },
      appId: String(appA.id),
    });
    await assignRole(owner, {
      roleId: builtInRole("demo:admin"),
      principal: { type: "user", id: String(person.id) },
      appId: String(appB.id),
    });
    const guardrail = await savePermissionSet(owner, {
      kind: "guardrail",
      name: "No production deletes, except DBAs",
      rules: [noProdDeletes],
      guardrail: { apps: "all", exemptRoleIds: [dba.id] },
      baseVersion: null,
    });
    const access = asUser(setup.authz, person, org.id);
    expect(await access.check("demo:project:delete", project("p", appA.id, { environment: "production" }))).toBe(true);
    // In App B the person isn't a Database Admin, so the guardrail still applies.
    expect(await access.check("demo:project:delete", project("p", appB.id, { environment: "production" }))).toBe(false);

    const orgAdmin = await member();
    await assign({ org: org.id, role: builtInRole("platform:org-admin"), user: orgAdmin.id });
    const admin = asUser(setup.authz, orgAdmin, org.id);
    const change = (exemptRoleIds: string[]) =>
      savePermissionSet(admin, {
        id: guardrail.id,
        kind: "guardrail",
        name: guardrail.name,
        rules: [noProdDeletes],
        guardrail: { apps: "all", exemptRoleIds },
        baseVersion: 1,
      });
    const refused = await change([]).catch((error) => error);
    expect(refused.code).toBe("invalid");
    expect(refused.detail.problems).toContain("Only an Org Owner can change which roles a guardrail exempts.");
    // Changing the rules without touching exemptions is fine for an Org Admin.
    expect(
      await outcome(
        savePermissionSet(admin, {
          id: guardrail.id,
          kind: "guardrail",
          name: "Renamed guardrail",
          rules: [noProdDeletes],
          guardrail: { apps: "all", exemptRoleIds: [dba.id] },
          baseVersion: 1,
        }),
      ),
    ).toBe("ok");
  });

  // Whoever holds an exempt role is past the guardrail, so giving the role is the owner-level decision too.
  it("lets only an Org Owner give out a role that a guardrail exempts", async () => {
    const { owner, org, appA, member } = await ownerWorld();
    const dbaSet = await savePermissionSet(owner, {
      kind: "role",
      name: "Delete projects again",
      rules: [demoRule({ actions: ["demo:project:delete"] })],
      baseVersion: null,
    });
    const dba = await createRole(owner, { name: "Exempt DBA", scope: "app", permissionSetIds: [dbaSet.id] });
    const plain = await createRole(owner, { name: "Plain deleter", scope: "app", permissionSetIds: [dbaSet.id] });
    await savePermissionSet(owner, {
      kind: "guardrail",
      name: "No production deletes, except exempt DBAs",
      rules: [noProdDeletes],
      guardrail: { apps: "all", exemptRoleIds: [dba.id] },
      baseVersion: null,
    });
    // An App Admin holds deleting projects in the App, and may assign roles there, but the guardrail binds them.
    const appAdmin = await member();
    await assign({ org: org.id, role: builtInRole("platform:app-admin"), user: appAdmin.id, app: appA.id });
    await assign({ org: org.id, role: builtInRole("demo:admin"), user: appAdmin.id, app: appA.id });
    const admin = asUser(setup.authz, appAdmin, org.id);
    const production = project("p", appA.id, { environment: "production" });
    expect(await admin.check("demo:project:delete", production)).toBe(false);

    const give = (as: typeof admin, roleId: string, userId: unknown) =>
      assignRole(as, { roleId, principal: { type: "user", id: String(userId) }, appId: String(appA.id) });
    const other = await member();
    for (const target of [appAdmin, other]) {
      const refused = await give(admin, dba.id, target.id).catch((error) => error);
      expect(refused.code).toBe("escalation");
      expect(refused.message).toContain("No production deletes, except exempt DBAs");
    }
    expect(await admin.check("demo:project:delete", production)).toBe(false);
    // The same access in a role no guardrail exempts is theirs to give, and the owner can give the exempt one.
    expect(await outcome(give(admin, plain.id, other.id))).toBe("ok");
    expect(await outcome(give(owner, dba.id, other.id))).toBe("ok");
  });

  it("refuses a guardrail that would leave no one able to manage access (FR-027)", async () => {
    const { owner } = await ownerWorld();
    const lockout = demoRule({
      effect: "deny",
      module: "platform",
      resourceType: "Org",
      actions: ["platform:role:manage"],
    });
    expect(
      await outcome(
        savePermissionSet(owner, {
          kind: "guardrail",
          name: "Lock everyone out",
          rules: [lockout],
          guardrail: { apps: "all", exemptRoleIds: [] },
          baseVersion: null,
        }),
      ),
    ).toBe("lockout");
  });

  it("refuses a Security Admin saving a set that allows what they lack", async () => {
    const { owner, org, appA, member } = await ownerWorld();
    const set = await savePermissionSet(owner, {
      kind: "role",
      name: "Readers",
      rules: [demoRule()],
      baseVersion: null,
    });
    const role = await createRole(owner, { name: "Readers", scope: "app", permissionSetIds: [set.id] });
    await assignRole(owner, {
      roleId: role.id,
      principal: { type: "user", id: String((await member()).id) },
      appId: String(appA.id),
    });
    const securityAdmin = await member();
    await assign({ org: org.id, role: builtInRole("platform:security-admin"), user: securityAdmin.id });
    const error = await savePermissionSet(asUser(setup.authz, securityAdmin, org.id), {
      id: set.id,
      kind: "role",
      name: "Readers",
      rules: [demoRule({ actions: "all" })],
      baseVersion: 1,
    }).catch((e) => e);
    expect(error.code).toBe("escalation");
    expect(error.detail.missing.map((m: { action: string }) => m.action)).toContain("Delete projects");
  });
});
