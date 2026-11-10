/**
 * US2: role assignments (004 task T031, FR-001, FR-006, FR-009, FR-012, FR-020a, SC-004).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { assignRole, unassignRole } from "../../../src/server/authz/admin.ts";
import { createCorePlatformAuthz } from "../../../src/server/authz/create-authz.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";
import { outcome } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { asServiceAccount, asUser, builtInRole, createTestAuthz, project, type TestAuthz, worlds } from "./helpers.ts";

describe("role assignments", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestAuthz;
  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
  });

  async function ownedWorld() {
    const base = await world();
    await assign({ org: base.org.id, role: builtInRole("platform:org-owner"), user: base.user.id });
    return { ...base, owner: asUser(setup.authz, base.user, base.org.id) };
  }

  it("gives a team's App role to its members in that App only, and a whole-org role everywhere", async () => {
    const { org, owner, appA, appB } = await ownedWorld();
    const member = await make.user();
    await make.orgMember(org.id, member.id);
    const team = await make.team(org.id);
    await make.teamMember(team.id, org.id, member.id);
    await assignRole(owner, {
      roleId: builtInRole("demo:editor"),
      principal: { type: "team", id: String(team.id) },
      appId: String(appA.id),
    });
    const access = asUser(setup.authz, member, org.id);
    expect(await access.check("demo:project:update", project("p", appA.id))).toBe(true);
    expect(await access.check("demo:project:update", project("p", appB.id))).toBe(false);

    const viewer = await make.user();
    await make.orgMember(org.id, viewer.id);
    await assignRole(owner, {
      roleId: builtInRole("demo:viewer"),
      principal: { type: "user", id: String(viewer.id) },
      appId: null,
    });
    const viewing = asUser(setup.authz, viewer, org.id);
    expect(await viewing.check("demo:project:read", project("p", appA.id))).toBe(true);
    expect(await viewing.check("demo:project:read", project("p", appB.id))).toBe(true);
    expect(await viewing.check("demo:project:update", project("p", appA.id))).toBe(false);
  });

  it("applies removals on the next request, in another process too", async () => {
    const { org, owner, appA } = await ownedWorld();
    const member = await make.user();
    await make.orgMember(org.id, member.id);
    const team = await make.team(org.id);
    await make.teamMember(team.id, org.id, member.id);
    const assignment = await assignRole(owner, {
      roleId: builtInRole("demo:viewer"),
      principal: { type: "team", id: String(team.id) },
      appId: null,
    });
    // A second instance, as another server process would have, with its own cache.
    const other = createCorePlatformAuthz(setup.auth, { modules: [demoModule] });
    const here = asUser(setup.authz, member, org.id);
    const there = asUser(other, member, org.id);
    expect(await here.check("demo:project:read", project("p", appA.id))).toBe(true);
    expect(await there.check("demo:project:read", project("p", appA.id))).toBe(true);
    await database().query("delete from core_platform.team_members where team_id = $1", [team.id]);
    expect(await here.check("demo:project:read", project("p", appA.id))).toBe(false);
    expect(await there.check("demo:project:read", project("p", appA.id))).toBe(false);
    await make.teamMember(team.id, org.id, member.id);
    expect(await there.check("demo:project:read", project("p", appA.id))).toBe(true);
    await unassignRole(owner, { id: assignment.id });
    expect(await here.check("demo:project:read", project("p", appA.id))).toBe(false);
    expect(await there.check("demo:project:read", project("p", appA.id))).toBe(false);
  });

  it("gives new members, teams, service accounts and keys no access", async () => {
    const { org, appA } = await world();
    const member = await make.user();
    await make.orgMember(org.id, member.id);
    const account = await make.serviceAccount(org.id);
    expect(await asUser(setup.authz, member, org.id).check("demo:project:read", project("p", appA.id))).toBe(false);
    expect(await asServiceAccount(setup.authz, account, org.id).check("demo:project:read", project("p", appA.id))).toBe(
      false,
    );
    expect(await asUser(setup.authz, member, org.id).check("platform:role:read", { type: "platform::Org" })).toBe(
      false,
    );
    const [count] = await database().query(
      "select count(*)::int as n from core_platform.role_assignments where org_id = $1",
      [org.id],
    );
    expect(count?.n).toBe(0);
  });

  it("grants nothing through removed teams and Apps or disabled service accounts", async () => {
    const { org, owner, appA, appB } = await ownedWorld();
    const member = await make.user();
    await make.orgMember(org.id, member.id);
    const team = await make.team(org.id);
    await make.teamMember(team.id, org.id, member.id);
    await assignRole(owner, {
      roleId: builtInRole("demo:viewer"),
      principal: { type: "team", id: String(team.id) },
      appId: null,
    });
    await database().query("update core_platform.teams set removed_at = now() where id = $1", [team.id]);
    expect(await asUser(setup.authz, member, org.id).check("demo:project:read", project("p", appA.id))).toBe(false);

    const account = await make.serviceAccount(org.id);
    await assignRole(owner, {
      roleId: builtInRole("demo:viewer"),
      principal: { type: "service_account", id: String(account.id) },
      appId: String(appB.id),
    });
    expect(await asServiceAccount(setup.authz, account, org.id).check("demo:project:read", project("p", appB.id))).toBe(
      true,
    );
    await database().query("update core_platform.service_accounts set status = 'disabled' where id = $1", [account.id]);
    expect(await asServiceAccount(setup.authz, account, org.id).check("demo:project:read", project("p", appB.id))).toBe(
      false,
    );
    await database().query("update core_platform.service_accounts set status = 'active' where id = $1", [account.id]);
    await database().query("update core_platform.apps set removed_at = now() where id = $1", [appB.id]);
    expect(await asServiceAccount(setup.authz, account, org.id).check("demo:project:read", project("p", appB.id))).toBe(
      false,
    );
  });

  it("assigns App Admin only for one App, and org roles only for the whole org", async () => {
    const { org, owner, appA } = await ownedWorld();
    const member = await make.user();
    await make.orgMember(org.id, member.id);
    const principal = { type: "user" as const, id: String(member.id) };
    expect(
      await outcome(assignRole(owner, { roleId: builtInRole("platform:app-admin"), principal, appId: null })),
    ).toBe("invalid");
    expect(
      await outcome(
        assignRole(owner, { roleId: builtInRole("platform:app-admin"), principal, appId: String(appA.id) }),
      ),
    ).toBe("ok");
    expect(
      await outcome(
        assignRole(owner, { roleId: builtInRole("platform:user-admin"), principal, appId: String(appA.id) }),
      ),
    ).toBe("invalid");
    expect(
      await outcome(assignRole(owner, { roleId: builtInRole("platform:user-admin"), principal, appId: null })),
    ).toBe("ok");
  });

  it("records every change as an admin change", async () => {
    const { org, owner, appA } = await ownedWorld();
    const member = await make.user();
    await make.orgMember(org.id, member.id);
    const assignment = await assignRole(owner, {
      roleId: builtInRole("demo:viewer"),
      principal: { type: "user", id: String(member.id) },
      appId: String(appA.id),
    });
    await unassignRole(owner, { id: assignment.id });
    const rows = await database().query<{ action: string; source: string }>(
      "select action, source from core_platform.audit_log where org_id = $1 and kind = 'admin_change' order by at, id",
      [org.id],
    );
    expect(rows).toEqual([
      { action: "platform:role:assigned", source: "console" },
      { action: "platform:role:unassigned", source: "console" },
    ]);
  });
});
