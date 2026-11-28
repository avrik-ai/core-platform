/**
 * Granting only what you hold, and lockout (004 task T032, FR-021a, FR-027, research R11 and R18, spec US2
 * scenarios 7 to 9).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import { assignRole, unassignRole } from "../../../src/server/authz/admin.ts";
import { outcome } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  asUser,
  builtInRole,
  createTestAuthz,
  demoRule,
  project,
  storeSet,
  type TestAuthz,
  worlds,
} from "./helpers.ts";

const rethrow = <T>(value: T): T => {
  if (value instanceof Error) throw value;
  return value;
};

describe("granting and lockout", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestAuthz;
  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
  });
  const user = (id: unknown) => ({ type: "user" as const, id: String(id) });

  async function orgWithOwner() {
    const base = await world();
    const owner = await assign({ org: base.org.id, role: builtInRole("platform:org-owner"), user: base.user.id });
    const member = async () => {
      const row = await make.user();
      await make.orgMember(base.org.id, row.id);
      return row;
    };
    return { ...base, ownerAssignment: owner, member };
  }

  it("lets an App Admin grant within their App and their own access only", async () => {
    const { org, appA, appB, member } = await orgWithOwner();
    const admin = await member();
    await assign({ org: org.id, role: builtInRole("platform:app-admin"), user: admin.id, app: appA.id });
    await assign({ org: org.id, role: builtInRole("demo:editor"), user: admin.id, app: appA.id });
    const teammate = await member();
    const access = asUser(setup.authz, admin, org.id);
    expect(
      await outcome(
        assignRole(access, {
          roleId: builtInRole("demo:editor"),
          principal: user(teammate.id),
          appId: String(appA.id),
        }),
      ),
    ).toBe("ok");
    expect(
      await outcome(
        assignRole(access, { roleId: builtInRole("demo:owner"), principal: user(teammate.id), appId: String(appA.id) }),
      ),
    ).toBe("escalation");
    // Another App, or the whole org: App Admin's role:assign doesn't reach there, so it's not found.
    expect(
      await outcome(
        assignRole(access, {
          roleId: builtInRole("demo:viewer"),
          principal: user(teammate.id),
          appId: String(appB.id),
        }),
      ),
    ).toBe("not-found");
    expect(
      await outcome(
        assignRole(access, { roleId: builtInRole("demo:viewer"), principal: user(teammate.id), appId: null }),
      ),
    ).toBe("not-found");
  });

  it("lets an App Admin make someone else App Admin of the same App (feature 008)", async () => {
    const { org, appA, member } = await orgWithOwner();
    const admin = await member();
    await assign({ org: org.id, role: builtInRole("platform:app-admin"), user: admin.id, app: appA.id });
    const teammate = await member();
    const access = asUser(setup.authz, admin, org.id);
    // App Admin's actions that also apply to the Org grant nothing on the Org when assigned for one App.
    expect(
      await outcome(
        assignRole(access, {
          roleId: builtInRole("platform:app-admin"),
          principal: user(teammate.id),
          appId: String(appA.id),
        }),
      ),
    ).toBe("ok");
  });

  it("refuses a User Admin assigning Org Owner to anyone, naming what's missing", async () => {
    const { org, member } = await orgWithOwner();
    const admin = await member();
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: admin.id });
    const access = asUser(setup.authz, admin, org.id);
    for (const target of [admin, await member()]) {
      const error = await assignRole(access, {
        roleId: builtInRole("platform:org-owner"),
        principal: user(target.id),
        appId: null,
      }).catch((e) => e);
      expect(error).toBeInstanceOf(CorePlatformAdminError);
      expect(error.code).toBe("escalation");
      expect(error.detail.missing).toEqual([{ action: "everything in the org", scope: "whole org" }]);
    }
    // Within what they hold, they can grant.
    expect(
      await outcome(
        assignRole(access, {
          roleId: builtInRole("platform:auditor"),
          principal: user((await member()).id),
          appId: null,
        }),
      ),
    ).toBe("escalation");
    expect(
      await outcome(
        assignRole(access, {
          roleId: builtInRole("platform:user-admin"),
          principal: user((await member()).id),
          appId: null,
        }),
      ),
    ).toBe("ok");
  });

  it("passes grants whose conditions are within the admin's, and refuses passing on created-by-me access", async () => {
    const { org, appA, member } = await orgWithOwner();
    const admin = await member();
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: admin.id });
    const sandbox = await storeSet(database, setup.authz, org.id, {
      rules: [
        demoRule({
          actions: ["demo:project:update"],
          conditions: [{ kind: "attribute", name: "environment", values: ["sandbox"] }],
        }),
      ],
    });
    await assign({ org: org.id, role: sandbox.roleId as string, user: admin.id });
    const narrower = await storeSet(database, setup.authz, org.id, {
      rules: [
        demoRule({
          actions: ["demo:project:update"],
          conditions: [
            { kind: "attribute", name: "environment", values: ["sandbox"] },
            { kind: "tag", key: "team", values: ["data"] },
          ],
        }),
      ],
    });
    const broader = await storeSet(database, setup.authz, org.id, {
      rules: [demoRule({ actions: ["demo:project:update"] })],
    });
    const own = await storeSet(database, setup.authz, org.id, {
      rules: [
        demoRule({
          actions: ["demo:project:update"],
          conditions: [{ kind: "createdByMe" }, { kind: "attribute", name: "environment", values: ["sandbox"] }],
        }),
      ],
    });
    const access = asUser(setup.authz, admin, org.id);
    const target = user((await member()).id);
    expect(
      await outcome(
        assignRole(access, { roleId: narrower.roleId as string, principal: target, appId: String(appA.id) }),
      ),
    ).toBe("ok");
    expect(
      await outcome(
        assignRole(access, { roleId: broader.roleId as string, principal: target, appId: String(appA.id) }),
      ),
    ).toBe("escalation");
    expect(
      await outcome(assignRole(access, { roleId: own.roleId as string, principal: target, appId: String(appA.id) })),
    ).toBe("ok");

    // An admin who may only change their own projects can't give that to someone else (research R11).
    const ownOnlyAdmin = await member();
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: ownOnlyAdmin.id });
    await assign({ org: org.id, role: own.roleId as string, user: ownOnlyAdmin.id });
    expect(
      await outcome(
        assignRole(asUser(setup.authz, ownOnlyAdmin, org.id), {
          roleId: own.roleId as string,
          principal: target,
          appId: null,
        }),
      ),
    ).toBe("escalation");
  });

  // Every combination of a grant's condition values is checked. Checking only the first few would pass a grant whose
  // later combinations the admin doesn't hold.
  it("checks every combination of a grant's conditions, and refuses one with too many to check", async () => {
    const { org, appA, member } = await orgWithOwner();
    const admin = await member();
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: admin.id });
    const sandbox = await storeSet(database, setup.authz, org.id, {
      rules: [
        demoRule({
          actions: ["demo:project:update"],
          conditions: [{ kind: "attribute", name: "environment", values: ["sandbox"] }],
        }),
      ],
    });
    await assign({ org: org.id, role: sandbox.roleId as string, user: admin.id });
    const values = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}${index}`);
    const tags = (sizes: number[]) =>
      sizes.map((size, index) => ({ kind: "tag" as const, key: `k${index}`, values: values(`v${index}-`, size) }));
    const grant = (environments: string[], sizes: number[]) =>
      storeSet(database, setup.authz, org.id, {
        rules: [
          demoRule({
            actions: ["demo:project:update"],
            conditions: [{ kind: "attribute", name: "environment", values: environments }, ...tags(sizes)],
          }),
        ],
      });
    const access = asUser(setup.authz, admin, org.id);
    const target = user((await member()).id);
    const assigning = async (roleId: unknown) =>
      assignRole(access, { roleId: roleId as string, principal: target, appId: String(appA.id) }).catch((e) => e);

    // 72 combinations, all in the sandbox: held.
    expect(await outcome(assigning((await grant(["sandbox"], [8, 9])).roleId).then(rethrow))).toBe("ok");
    // 144, the sandbox ones first: the production ones aren't held.
    const wider = await assigning((await grant(["sandbox", "production"], [8, 9])).roleId);
    expect((wider as CorePlatformAdminError).code).toBe("escalation");
    expect((wider as CorePlatformAdminError).message).toContain("Edit projects");
    // More than can be checked: refused as such, even though every one is in the sandbox.
    const many = await assigning((await grant(["sandbox"], [13, 13, 13])).roleId);
    expect((many as CorePlatformAdminError).code).toBe("escalation");
    expect((many as CorePlatformAdminError).message).toContain("every combination");
  });

  // Taking a Deny away gives what it withheld, so it's checked as granting that.
  it("refuses lifting a Deny the admin couldn't grant past, however it's lifted", async () => {
    const base = await orgWithOwner();
    const { org, appA, member } = base;
    const owner = asUser(setup.authz, base.user, org.id);
    const production = { kind: "attribute" as const, name: "environment", values: ["production"] };
    const read = await storeSet(database, setup.authz, org.id, { rules: [demoRule()] });
    const noProduction = await storeSet(database, setup.authz, org.id, {
      rules: [demoRule({ effect: "deny", conditions: [production] })],
    });
    // Held back from production themselves, and able to assign roles and manage teams.
    const admin = await member();
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: admin.id });
    await assign({ org: org.id, role: read.roleId as string, user: admin.id });
    const own = await assign({ org: org.id, role: noProduction.roleId as string, user: admin.id });
    const access = asUser(setup.authz, admin, org.id);
    const other = await member();
    await assign({ org: org.id, role: read.roleId as string, user: other.id });
    const others = await assign({ org: org.id, role: noProduction.roleId as string, user: other.id });
    const inProduction = project("p", appA.id, { environment: "production" });

    for (const assignment of [own, others]) {
      const refused = await unassignRole(access, { id: String(assignment.id) }).catch((e) => e);
      expect((refused as CorePlatformAdminError).code).toBe("escalation");
    }
    expect(await access.check("demo:project:read", inProduction)).toBe(false);
    // An admin who reads production can lift it for someone else, and an Org Owner for anyone.
    const free = await member();
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: free.id });
    await assign({ org: org.id, role: read.roleId as string, user: free.id });
    expect(await outcome(unassignRole(asUser(setup.authz, free, org.id), { id: String(others.id) }))).toBe("ok");
    expect(await outcome(unassignRole(owner, { id: String(own.id) }))).toBe("ok");
    // An assignment with no Deny rules is unassigned as before.
    const plain = await assign({ org: org.id, role: read.roleId as string, user: (await member()).id });
    expect(await outcome(unassignRole(access, { id: String(plain.id) }))).toBe("ok");
  });

  it("counts the admin's own Deny rules as access they don't hold", async () => {
    const { org, appA, appB, member } = await orgWithOwner();
    const production = { kind: "attribute" as const, name: "environment", values: ["production"] };
    const readExceptProduction = await storeSet(database, setup.authz, org.id, {
      rules: [demoRule(), demoRule({ effect: "deny", conditions: [production] })],
    });
    const admin = await member();
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: admin.id });
    await assign({ org: org.id, role: readExceptProduction.roleId as string, user: admin.id });
    const read = await storeSet(database, setup.authz, org.id, { rules: [demoRule()] });
    const readSandbox = await storeSet(database, setup.authz, org.id, {
      rules: [demoRule({ conditions: [{ kind: "attribute", name: "environment", values: ["sandbox"] }] })],
    });
    const access = asUser(setup.authz, admin, org.id);
    const target = user((await member()).id);
    const grant = (roleId: string | null, appId: unknown = null) =>
      outcome(
        assignRole(access, {
          roleId: roleId as string,
          principal: target,
          appId: appId === null ? null : String(appId),
        }),
      );

    // Reading every project would include the production ones the admin is denied.
    expect(await grant(read.roleId)).toBe("escalation");
    expect(await grant(read.roleId, appA.id)).toBe("escalation");
    // Within the conditions the Deny doesn't reach, and with the same Deny, it's what the admin holds.
    expect(await grant(readSandbox.roleId)).toBe("ok");
    expect(await grant(readExceptProduction.roleId, appA.id)).toBe("ok");

    // A Deny limited to one App: granting for the whole org reaches that App, granting for another App doesn't.
    const appLimited = await storeSet(database, setup.authz, org.id, {
      rules: [demoRule(), demoRule({ effect: "deny", scope: { kind: "apps", appIds: [String(appB.id)] } })],
    });
    const admin2 = await member();
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: admin2.id });
    await assign({ org: org.id, role: appLimited.roleId as string, user: admin2.id });
    const access2 = asUser(setup.authz, admin2, org.id);
    const grant2 = (appId: string | null) =>
      outcome(assignRole(access2, { roleId: read.roleId as string, principal: target, appId }));
    expect(await grant2(null)).toBe("escalation");
    expect(await grant2(String(appB.id))).toBe("escalation");
    expect(await grant2(String(appA.id))).toBe("ok");

    // A Deny on one project.
    const oneProject = await storeSet(database, setup.authz, org.id, {
      rules: [demoRule(), demoRule({ effect: "deny", scope: { kind: "resources", resourceIds: ["secret-project"] } })],
    });
    const admin3 = await member();
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: admin3.id });
    await assign({ org: org.id, role: oneProject.roleId as string, user: admin3.id });
    expect(
      await outcome(
        assignRole(asUser(setup.authz, admin3, org.id), {
          roleId: read.roleId as string,
          principal: target,
          appId: String(appA.id),
        }),
      ),
    ).toBe("escalation");
  });

  it("checks what a grant's own Deny leaves through `except`, groups included", async () => {
    const { org, appA, member } = await orgWithOwner();
    const admin = await member();
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: admin.id });
    // Denied everything but reading, by group: the grantee can read projects, which this admin can't.
    const readOnly = await storeSet(database, setup.authz, org.id, {
      rules: [
        demoRule({ actions: "all" }),
        { ...demoRule({ effect: "deny", actions: "all" }), module: "*", resourceType: "*", except: ["demo:read-all"] },
      ],
    });
    const access = asUser(setup.authz, admin, org.id);
    const target = user((await member()).id);
    expect(
      await outcome(
        assignRole(access, { roleId: readOnly.roleId as string, principal: target, appId: String(appA.id) }),
      ),
    ).toBe("escalation");
  });

  it("counts a Deny on particular Apps when granting for the whole org", async () => {
    const { org, appA, appB, member } = await orgWithOwner();
    const appRead = { module: "platform", resourceType: "App", actions: ["platform:app:read"] };
    const allButB = await storeSet(database, setup.authz, org.id, {
      rules: [
        demoRule(appRead),
        demoRule({ ...appRead, effect: "deny", scope: { kind: "resources", resourceIds: [String(appB.id)] } }),
      ],
    });
    const everyApp = await storeSet(database, setup.authz, org.id, { rules: [demoRule(appRead)] });
    const admin = await member();
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: admin.id });
    await assign({ org: org.id, role: allButB.roleId as string, user: admin.id });
    const access = asUser(setup.authz, admin, org.id);
    const target = user((await member()).id);
    const grant = (appId: string | null) =>
      outcome(assignRole(access, { roleId: everyApp.roleId as string, principal: target, appId }));
    expect(await grant(null)).toBe("escalation");
    expect(await grant(String(appA.id))).toBe("ok");
  });

  it("lets Org Owners grant anything, and not Org Admins", async () => {
    const { org, user: owner, member } = await orgWithOwner();
    const orgAdmin = await member();
    await assign({ org: org.id, role: builtInRole("platform:org-admin"), user: orgAdmin.id });
    expect(
      await outcome(
        assignRole(asUser(setup.authz, owner, org.id), {
          roleId: builtInRole("platform:org-owner"),
          principal: user((await member()).id),
          appId: null,
        }),
      ),
    ).toBe("ok");
    expect(
      await outcome(
        assignRole(asUser(setup.authz, orgAdmin, org.id), {
          roleId: builtInRole("platform:org-owner"),
          principal: user((await member()).id),
          appId: null,
        }),
      ),
    ).toBe("escalation");
  });

  it("stops an admin using an App-limited credential from granting for the whole org", async () => {
    const { org, user: owner, appA, member } = await orgWithOwner();
    const limitedOwner = asUser(setup.authz, owner, org.id, {
      credentialAppId: String(appA.id),
      via: "personal_token",
    });
    // Assigning for the whole org needs role:assign on the org, which an App-limited credential can't reach.
    expect(
      await outcome(
        assignRole(limitedOwner, {
          roleId: builtInRole("demo:viewer"),
          principal: user((await member()).id),
          appId: null,
        }),
      ),
    ).toBe("not-found");
  });

  it("refuses removing the last Org Owner, also when two removals race", async () => {
    const { org, user: owner, ownerAssignment, member } = await orgWithOwner();
    const access = asUser(setup.authz, owner, org.id);
    expect(await outcome(unassignRole(access, { id: String(ownerAssignment.id) }))).toBe("lockout");
    const second = await member();
    const secondAssignment = await assignRole(access, {
      roleId: builtInRole("platform:org-owner"),
      principal: user(second.id),
      appId: null,
    });
    const results = await Promise.all([
      outcome(unassignRole(access, { id: String(ownerAssignment.id) })),
      outcome(unassignRole(asUser(setup.authz, second, org.id), { id: secondAssignment.id })),
    ]);
    expect(results.sort()).toEqual(["lockout", "ok"]);
    const [remaining] = await database().query(
      "select count(*)::int as n from core_platform.role_assignments where org_id = $1 and role_id = $2",
      [org.id, builtInRole("platform:org-owner")],
    );
    expect(remaining?.n).toBe(1);
  });
});
