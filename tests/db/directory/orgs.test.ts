/**
 * Org settings and lifecycle (005 task T054; FR-021, FR-022, FR-022a to FR-022c): settings and their checks, the logo,
 * ownership, scheduled deletion and cancelling, the 30-day deadline, and creating orgs with the setting on and off.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError, createPersonalToken } from "../../../src/server/auth/admin.ts";
import { authenticateRequest } from "../../../src/server/auth/identity.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { actorFor, assignRoleAs, unassignRoleAs } from "../../../src/server/authz/admin.ts";
import {
  cancelOrgDeletion,
  createOrg,
  getOrgSettings,
  scheduleOrgDeletion,
  setOrgLogo,
  updateOrgSettings,
} from "../../../src/server/directory/orgs.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  accessFor,
  auditActions,
  builtInRole,
  createTestDirectory,
  identityFor,
  sessionFor,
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
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe("org settings and lifecycle", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestDirectory;

  beforeAll(async () => {
    setup = createTestDirectory(database());
    await setup.authz.syncBuiltIns();
  });

  async function setupOrg() {
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    return { org, ownerUser: user, owner: accessFor(setup, user, org.id) };
  }

  const slug = () => `org-${Math.random().toString(36).slice(2, 10)}`;

  it("changes name, address, time zone and language, refusing bad values, taken addresses and stale edits", async () => {
    const { owner } = await setupOrg();
    const before = await getOrgSettings(owner);
    expect(await code(updateOrgSettings(owner, { timezone: "Mars/Olympus", base: before.base }))).toBe("invalid");
    expect(await code(updateOrgSettings(owner, { locale: "not a language!", base: before.base }))).toBe("invalid");
    const other = await make.org();
    expect(await code(updateOrgSettings(owner, { slug: String(other.slug), base: before.base }))).toBe("taken");
    const next = slug();
    const after = await updateOrgSettings(owner, {
      name: "Renamed",
      slug: next,
      timezone: "Europe/Berlin",
      locale: "de-DE",
      base: before.base,
    });
    expect(after).toMatchObject({ name: "Renamed", slug: next, timezone: "Europe/Berlin", locale: "de-DE" });
    expect(await code(updateOrgSettings(owner, { name: "Again", base: before.base }))).toBe("stale");
  });

  it("is not found without permission to manage settings", async () => {
    const { org } = await setupOrg();
    const plain = await make.user();
    await make.orgMember(org.id, plain.id);
    expect(await code(getOrgSettings(accessFor(setup, plain, org.id)))).toBe("not-found");
  });

  it("stores a logo, deleting the one it replaces", async () => {
    const { org, owner } = await setupOrg();
    let settings = await getOrgSettings(owner);
    settings = await setOrgLogo(owner, { image: png, base: settings.base });
    expect(settings.logo).toMatch(/\/images\/.+\?exp=\d+&sig=/);
    settings = await setOrgLogo(owner, { image: png, base: settings.base });
    const images = await database().query("select id from core_platform.images where org_id = $1", [org.id]);
    expect(images).toHaveLength(1);
    expect(await code(setOrgLogo(owner, { image: new TextEncoder().encode("<svg/>"), base: settings.base }))).toBe(
      "invalid",
    );
  });

  it("lets an Org Owner make another member Org Owner, and then step down", async () => {
    const { org, ownerUser, owner } = await setupOrg();
    const next = await make.user();
    await make.orgMember(org.id, next.id);
    await assignRoleAs(actorFor(owner), {
      roleId: builtInRole("platform:org-owner"),
      principal: { type: "user", id: String(next.id) },
      appId: null,
    });
    const [mine] = await database().query(
      "select id from core_platform.role_assignments where user_id = $1 and role_id = $2",
      [ownerUser.id, builtInRole("platform:org-owner")],
    );
    await unassignRoleAs(actorFor(accessFor(setup, next, org.id)), { id: String(mine?.id) });
  });

  it("schedules deletion: access ends at once, Org Owners are emailed and can cancel within 30 days", async () => {
    const { org, ownerUser, owner } = await setupOrg();
    const member = await make.user();
    await make.orgMember(org.id, member.id);
    const { token } = await createPersonalToken(
      { db: internalsOf(setup.directory.auth).environment.db, baseURL: BASE_URL },
      {
        userId: String(member.id),
        orgId: String(org.id),
        name: "CLI",
        expiresAt: new Date(Date.now() + 86_400_000),
        viaSsoSession: false,
      },
    );
    const viaToken = () =>
      authenticateRequest(
        setup.directory.auth,
        new Request(`${BASE_URL}/x`, { headers: { authorization: `Bearer ${token}` } }),
      );
    expect(await viaToken()).not.toBeNull();
    // Set up before the deletion: a suspended owner keeps the role, and a removed team keeps its assignments.
    const suspended = await make.user();
    await make.orgMember(org.id, suspended.id);
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: suspended.id });
    await database().query(
      "update core_platform.org_members set status = 'suspended' where org_id = $1 and user_id = $2",
      [org.id, suspended.id],
    );
    const viaTeam = await make.user();
    await make.orgMember(org.id, viaTeam.id);
    const team = await make.team(org.id);
    await make.teamMember(team.id, org.id, viaTeam.id);
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), team: team.id });
    await database().query("update core_platform.teams set removed_at = now() where id = $1", [team.id]);
    const cancelAs = (person: typeof suspended) =>
      code(cancelOrgDeletion(identityFor(person, org.id), setup.directory, { orgId: String(org.id) }));
    expect(await code(scheduleOrgDeletion(owner, { confirmName: "wrong" }))).toBe("invalid");
    const { restorableUntil } = await scheduleOrgDeletion(owner, { confirmName: String(org.name) });
    expect(new Date(restorableUntil).getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);
    expect(await viaToken()).toBeNull();
    expect(setup.mail.lastTo(String(ownerUser.email))?.subject).toContain("scheduled for deletion");

    // The address stays reserved.
    const other = await setupOrg();
    const otherSettings = await getOrgSettings(other.owner);
    expect(await code(updateOrgSettings(other.owner, { slug: String(org.slug), base: otherSettings.base }))).toBe(
      "taken",
    );

    expect(await code(cancelOrgDeletion(identityFor(member, org.id), setup.directory, { orgId: String(org.id) }))).toBe(
      "not-found",
    );
    // A suspended owner, and one whose Owner came from a removed team, can't decide for the org.
    expect(await cancelAs(suspended)).toBe("not-found");
    expect(await cancelAs(viaTeam)).toBe("not-found");

    await cancelOrgDeletion(identityFor(ownerUser, org.id), setup.directory, { orgId: String(org.id) });
    expect(await viaToken()).not.toBeNull();
    expect(await auditActions(database, org.id)).toEqual(
      expect.arrayContaining(["platform:org:deletion-scheduled", "platform:org:deletion-cancelled"]),
    );
  });

  it("refuses cancelling after 30 days and records the deletion as final once", async () => {
    const { org, ownerUser, owner } = await setupOrg();
    await scheduleOrgDeletion(owner, { confirmName: String(org.name) });
    await database().query(
      "update core_platform.orgs set restorable_until = now() - interval '1 minute' where id = $1",
      [org.id],
    );
    const identity = identityFor(ownerUser, org.id);
    expect(await code(cancelOrgDeletion(identity, setup.directory, { orgId: String(org.id) }))).toBe("invalid");
    expect(await code(cancelOrgDeletion(identity, setup.directory, { orgId: String(org.id) }))).toBe("invalid");
    expect(
      (await auditActions(database, org.id)).filter((action) => action === "platform:org:deletion-finalized"),
    ).toHaveLength(1);
    // The address is free again.
    const other = await setupOrg();
    const settings = await getOrgSettings(other.owner);
    expect(await code(updateOrgSettings(other.owner, { slug: String(org.slug), base: settings.base }))).toBe("ok");
  });

  it("creates orgs from the console only when the installation allows it, at most 5 a day", async () => {
    const person = await make.user({ email_verified: true });
    expect(await code(createOrg(sessionFor(person), setup.directory, { name: "Nope", slug: slug() }))).toBe(
      "not-found",
    );
    const open = createTestDirectory(database(), { orgs: { allowCreation: true } });
    const { orgId } = await createOrg(sessionFor(person), open.directory, { name: "Mine", slug: slug() });
    const [owner] = await database().query(
      "select 1 from core_platform.role_assignments where org_id = $1 and user_id = $2 and role_id = $3",
      [orgId, person.id, builtInRole("platform:org-owner")],
    );
    expect(owner).toBeDefined();
    for (let i = 0; i < 4; i++)
      await createOrg(sessionFor(person), open.directory, { name: `More ${i}`, slug: slug() });
    expect(await code(createOrg(sessionFor(person), open.directory, { name: "Sixth", slug: slug() }))).toBe("limit");
  });
});
