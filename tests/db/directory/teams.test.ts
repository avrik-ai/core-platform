/**
 * Teams (005 task T039; FR-014 to FR-016): unique names, stale renames, members' access following their teams on the
 * next request, deleting, managed teams, and denials.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import { actorFor, assignRoleAs } from "../../../src/server/authz/admin.ts";
import {
  addTeamMembers,
  createTeam,
  getTeam,
  listTeams,
  removeTeam,
  removeTeamMember,
  updateTeam,
} from "../../../src/server/directory/teams.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  accessFor,
  auditActions,
  builtInRole,
  createTestDirectory,
  project,
  scimManage,
  type TestDirectory,
  worlds,
} from "./helpers.ts";

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof CorePlatformAdminError) return error.code;
    throw error;
  }
};

describe("teams", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestDirectory;

  beforeAll(async () => {
    setup = createTestDirectory(database());
    await setup.authz.syncBuiltIns();
  });

  async function setupOrg() {
    const { org, user, appA } = await world();
    await database().query(`update core_platform.apps set enabled_modules = '["demo"]' where id = $1`, [appA.id]);
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    return { org, owner: accessFor(setup, user, org.id), appA };
  }

  async function member(orgId: unknown) {
    const user = await make.user();
    await make.orgMember(orgId, user.id);
    return user;
  }

  it("creates teams with names unique ignoring case, and refuses stale renames", async () => {
    const { owner } = await setupOrg();
    const team = await createTeam(owner, { name: "Analysts", description: "Data people" });
    expect(await code(createTeam(owner, { name: "analysts" }))).toBe("taken");
    const renamed = await updateTeam(owner, { id: team.id, name: "Data Analysts", base: team.base });
    expect(renamed.name).toBe("Data Analysts");
    expect(await code(updateTeam(owner, { id: team.id, name: "Again", base: team.base }))).toBe("stale");
    expect((await listTeams(owner)).items.map((row) => row.name)).toEqual(["Data Analysts"]);
  });

  it("gives members the team's roles on their next request, and takes them away when removed", async () => {
    const { org, owner, appA } = await setupOrg();
    const team = await createTeam(owner, { name: "Readers" });
    const ada = await member(org.id);
    const bob = await member(org.id);
    await addTeamMembers(owner, { id: team.id, userIds: [String(ada.id), String(bob.id)] });
    await assignRoleAs(actorFor(owner), {
      roleId: builtInRole("demo:viewer"),
      principal: { type: "team", id: team.id },
      appId: String(appA.id),
    });
    const resource = project("p1", appA.id);
    expect(await accessFor(setup, ada, org.id).check("demo:project:read", resource)).toBe(true);
    expect(await accessFor(setup, bob, org.id).check("demo:project:read", resource)).toBe(true);
    const after = await removeTeamMember(owner, { id: team.id, userId: String(ada.id) });
    expect(after.people.map((person) => person.id)).toEqual([String(bob.id)]);
    expect(await accessFor(setup, ada, org.id).check("demo:project:read", resource)).toBe(false);
    await removeTeam(owner, { id: team.id, base: after.base });
    expect(await accessFor(setup, bob, org.id).check("demo:project:read", resource)).toBe(false);
    expect(await auditActions(database, org.id)).toEqual(
      expect.arrayContaining(["platform:team:member-added", "platform:team:member-removed", "platform:team:removed"]),
    );
    expect(await code(getTeam(owner, { id: team.id }))).toBe("not-found");
  });

  it("only adds members of the org", async () => {
    const { owner } = await setupOrg();
    const team = await createTeam(owner, { name: "Closed" });
    const outsider = await make.user();
    expect(await code(addTeamMembers(owner, { id: team.id, userIds: [String(outsider.id)] }))).toBe("invalid");
  });

  it("refuses membership changes to teams the identity provider manages, but roles still work", async () => {
    const { org, owner, appA } = await setupOrg();
    const team = await createTeam(owner, { name: "From IdP" });
    await scimManage(database, org.id, { teams: [team.id] });
    const person = await member(org.id);
    expect(await code(addTeamMembers(owner, { id: team.id, userIds: [String(person.id)] }))).toBe("managed");
    expect(await code(removeTeam(owner, { id: team.id, base: team.base }))).toBe("managed");
    await assignRoleAs(actorFor(owner), {
      roleId: builtInRole("demo:viewer"),
      principal: { type: "team", id: team.id },
      appId: String(appA.id),
    });
    expect((await getTeam(owner, { id: team.id })).managed).toBe(true);
    expect((await getTeam(owner, { id: team.id })).roles).toHaveLength(1);
  });

  it("is not found without permission to read or manage teams", async () => {
    const { org, owner } = await setupOrg();
    const team = await createTeam(owner, { name: "Private" });
    const plain = accessFor(setup, await member(org.id), org.id);
    expect(await code(listTeams(plain))).toBe("not-found");
    expect(await code(getTeam(plain, { id: team.id }))).toBe("not-found");
    const reader = await member(org.id);
    await assign({ org: org.id, role: builtInRole("platform:auditor"), user: reader.id });
    const auditor = accessFor(setup, reader, org.id);
    expect(await code(getTeam(auditor, { id: team.id }))).toBe("ok");
    expect(await code(createTeam(auditor, { name: "Nope" }))).toBe("not-found");
  });
});
