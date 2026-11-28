/**
 * The members list and membership changes (005 task T015; research R7): filters and paging without totals, the
 * directory rule, suspension and removal on the next request, leaving, lockout, managed members and stale edits.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError, createPersonalToken } from "../../../src/server/auth/admin.ts";
import { authenticateRequest } from "../../../src/server/auth/identity.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { switchOrg } from "../../../src/server/auth/orgs.ts";
import {
  getMember,
  leaveOrg,
  listMembers,
  reactivateMember,
  removeMember,
  suspendMember,
} from "../../../src/server/directory/members.ts";
import { BASE_URL, browser } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  accessFor,
  auditActions,
  builtInRole,
  createTestDirectory,
  identityFor,
  project,
  scimManage,
  type TestDirectory,
  worlds,
} from "./helpers.ts";

const PASSWORD = "correct horse battery staple";
const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof CorePlatformAdminError) return error.code;
    throw error;
  }
};

describe("members", () => {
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
    return { org, owner: accessFor(setup, user, org.id), ownerUser: user, appA };
  }

  async function member(orgId: unknown, row: Record<string, unknown> = {}) {
    const user = await make.user(row);
    await make.orgMember(orgId, user.id);
    return user;
  }

  it("lists members and pending invitations with teams, roles and filters, paged without totals", async () => {
    const { org, owner, appA } = await setupOrg();
    const ada = await member(org.id, { name: "Ada Lovelace", email: `ada-${org.id}@example.com` });
    const bob = await member(org.id, { name: "Bob", email: `bob-${org.id}@example.com` });
    const team = await make.team(org.id, { name: "Analysts" });
    await make.teamMember(team.id, org.id, bob.id);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), team: team.id, app: appA.id });
    await assign({ org: org.id, role: builtInRole("demo:editor"), user: ada.id, app: appA.id });
    await database().query(
      `insert into core_platform.invitations (id, org_id, email, email_key, token_hash, expires_at)
       values (gen_random_uuid(), $1, 'carol@example.com', 'carol@example.com', repeat('c', 64), now() + interval '7 days')`,
      [org.id],
    );

    const all = await listMembers(owner, { limit: 100 });
    expect(all.next).toBeNull();
    expect(all).not.toHaveProperty("total");
    const byEmail = new Map(all.items.map((row) => [row.email, row]));
    expect(byEmail.get(String(bob.email))?.teams.map((t) => t.name)).toEqual(["Analysts"]);
    expect(byEmail.get(String(bob.email))?.roles).toEqual([
      expect.objectContaining({ name: "Demo Viewer", appName: "Sales", via: "team", teamName: "Analysts" }),
    ]);
    expect(byEmail.get(String(ada.email))?.roles).toEqual([
      expect.objectContaining({ name: "Demo Editor", via: "direct" }),
    ]);
    expect(byEmail.get("carol@example.com")).toMatchObject({ kind: "invitation", status: "invited" });

    expect((await listMembers(owner, { q: "lovelace" })).items.map((row) => row.email)).toEqual([String(ada.email)]);
    expect((await listMembers(owner, { status: "invited" })).items.map((row) => row.email)).toEqual([
      "carol@example.com",
    ]);
    expect((await listMembers(owner, { teamId: String(team.id) })).items.map((row) => row.email)).toEqual([
      String(bob.email),
    ]);
    expect((await listMembers(owner, { roleId: builtInRole("demo:viewer") })).items.map((row) => row.email)).toEqual([
      String(bob.email),
    ]);

    const first = await listMembers(owner, { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.next).not.toBeNull();
    const second = await listMembers(owner, { limit: 2, cursor: first.next });
    expect(second.items.map((row) => row.id)).not.toContain(first.items[0]?.id);
  });

  it("is not found without permission to read users", async () => {
    const { org } = await setupOrg();
    const plain = await member(org.id);
    const access = accessFor(setup, plain, org.id);
    expect(await code(listMembers(access))).toBe("not-found");
    expect(await code(getMember(access, { userId: String(plain.id) }))).toBe("not-found");
  });

  it("reports last activity in the org from switching in, sessions and personal tokens", async () => {
    const { org, owner } = await setupOrg();
    const person = await member(org.id);
    await database().query(
      "update core_platform.org_members set last_used_at = now() - interval '3 days' where user_id = $1",
      [person.id],
    );
    const { id } = await createPersonalToken(
      { db: internalsOf(setup.directory.auth).environment.db, baseURL: BASE_URL },
      {
        userId: String(person.id),
        orgId: String(org.id),
        name: "CLI",
        expiresAt: new Date(Date.now() + 86_400_000),
        viaSsoSession: false,
      },
    );
    await database().query("update core_platform.api_keys set last_used_at = now() - interval '1 hour' where id = $1", [
      id,
    ]);
    const row = await getMember(owner, { userId: String(person.id) });
    expect(Date.now() - new Date(String(row.lastActiveAt)).getTime()).toBeLessThan(2 * 3_600_000);
  });

  it("suspends: the next request in the org is refused, other orgs still work, and reactivating restores roles", async () => {
    const { org, owner, appA } = await setupOrg();
    const email = `sus-${Date.now()}@example.com`;
    const person = browser(setup.directory.auth);
    await person.post("/sign-up/email", { email, password: PASSWORD });
    await person.get(setup.mail.lastTo(email)?.links[0] ?? "");
    const [user] = await database().query("select * from core_platform.users where email = $1", [email]);
    await make.orgMember(org.id, user?.id);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user?.id, app: appA.id });
    const other = await make.org();
    await make.orgMember(other.id, user?.id);
    const [session] = await database().query("select id from core_platform.sessions where user_id = $1", [user?.id]);
    await switchOrg(setup.directory.auth, String(session?.id), String(org.id));
    const { token } = await createPersonalToken(
      { db: internalsOf(setup.directory.auth).environment.db, baseURL: BASE_URL },
      {
        userId: String(user?.id),
        orgId: String(org.id),
        name: "CLI",
        expiresAt: new Date(Date.now() + 86_400_000),
        viaSsoSession: false,
      },
    );
    const viaSession = () =>
      authenticateRequest(setup.directory.auth, new Request(`${BASE_URL}/x`, { headers: person.headers() }));
    const viaToken = () =>
      authenticateRequest(
        setup.directory.auth,
        new Request(`${BASE_URL}/x`, { headers: { authorization: `Bearer ${token}` } }),
      );
    expect((await viaSession())?.orgId).toBe(String(org.id));
    expect((await viaToken())?.orgId).toBe(String(org.id));

    await suspendMember(owner, { userId: String(user?.id), base: "active" });
    expect((await viaSession())?.orgId ?? null).toBeNull();
    expect(await viaToken()).toBeNull();
    expect(await switchOrg(setup.directory.auth, String(session?.id), String(org.id))).toBe("not-found");
    expect(await switchOrg(setup.directory.auth, String(session?.id), String(other.id))).toBe("ok");

    const back = await reactivateMember(owner, { userId: String(user?.id), base: "suspended" });
    expect(back.status).toBe("active");
    expect(await accessFor(setup, user ?? {}, org.id).check("demo:project:read", project("p1", appA.id))).toBe(true);
    expect(await auditActions(database, org.id)).toEqual(
      expect.arrayContaining(["platform:member:suspended", "platform:member:reactivated"]),
    );
  });

  it("removes: membership, teams, roles and tokens go, the account and its history stay", async () => {
    const { org, owner, appA } = await setupOrg();
    const person = await member(org.id);
    const team = await make.team(org.id);
    await make.teamMember(team.id, org.id, person.id);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: person.id, app: appA.id });
    await removeMember(owner, { userId: String(person.id), base: "active" });
    const counts = await database().query(
      `select (select count(*) from core_platform.org_members where user_id = $1)::int as members,
              (select count(*) from core_platform.team_members where user_id = $1)::int as teams,
              (select count(*) from core_platform.role_assignments where user_id = $1)::int as roles,
              (select count(*) from core_platform.users where id = $1)::int as users`,
      [person.id],
    );
    expect(counts[0]).toEqual({ members: 0, teams: 0, roles: 0, users: 1 });
    expect(await accessFor(setup, person, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    expect(await auditActions(database, org.id)).toContain("platform:member:removed");
  });

  it("lets any member leave", async () => {
    const { org } = await setupOrg();
    const person = await member(org.id);
    await leaveOrg(identityFor(person, org.id), setup.directory);
    expect(
      await database().query("select 1 from core_platform.org_members where user_id = $1", [person.id]),
    ).toHaveLength(0);
  });

  it("refuses to remove or suspend the last Org Owner, including yourself", async () => {
    const { org, owner, ownerUser } = await setupOrg();
    expect(await code(suspendMember(owner, { userId: String(ownerUser.id), base: "active" }))).toBe("lockout");
    expect(await code(removeMember(owner, { userId: String(ownerUser.id), base: "active" }))).toBe("lockout");
    expect(await code(leaveOrg(identityFor(ownerUser, org.id), setup.directory))).toBe("lockout");
  });

  // Managing people doesn't reach above yourself.
  it("refuses a User Admin suspending or removing an Org Owner or an Org Admin, but not ordinary members", async () => {
    const { org, owner } = await setupOrg();
    const person = async (role?: string) => {
      const user = await make.user();
      await make.orgMember(org.id, user.id);
      if (role) await assign({ org: org.id, role: builtInRole(role), user: user.id });
      return user;
    };
    const userAdmin = accessFor(setup, await person("platform:user-admin"), org.id);
    const secondOwner = await person("platform:org-owner");
    const orgAdmin = await person("platform:org-admin");
    for (const target of [secondOwner, orgAdmin]) {
      expect(await code(suspendMember(userAdmin, { userId: String(target.id), base: "active" }))).toBe("escalation");
      expect(await code(removeMember(userAdmin, { userId: String(target.id), base: "active" }))).toBe("escalation");
    }
    // Someone with no administrative roles, with a product role the admin doesn't hold, and another User Admin.
    const editor = await person("demo:editor");
    const peer = await person("platform:user-admin");
    expect(await code(suspendMember(userAdmin, { userId: String(editor.id), base: "active" }))).toBe("ok");
    expect(await code(removeMember(userAdmin, { userId: String(peer.id), base: "active" }))).toBe("ok");
    // An Org Owner manages anyone.
    expect(await code(suspendMember(owner, { userId: String(orgAdmin.id), base: "active" }))).toBe("ok");
    expect(await code(removeMember(owner, { userId: String(secondOwner.id), base: "active" }))).toBe("ok");
  });

  it("refuses changes to members the identity provider manages", async () => {
    const { org, owner } = await setupOrg();
    const person = await member(org.id);
    await scimManage(database, org.id, { users: [person.id] });
    expect(await code(suspendMember(owner, { userId: String(person.id), base: "active" }))).toBe("managed");
    expect(await code(removeMember(owner, { userId: String(person.id), base: "active" }))).toBe("managed");
    expect((await getMember(owner, { userId: String(person.id) })).managed).toBe(true);
  });

  it("refuses a change based on an outdated status", async () => {
    const { org, owner } = await setupOrg();
    const person = await member(org.id);
    await suspendMember(owner, { userId: String(person.id), base: "active" });
    expect(await code(suspendMember(owner, { userId: String(person.id), base: "active" }))).toBe("stale");
    expect(await code(removeMember(owner, { userId: String(person.id), base: "active" }))).toBe("stale");
  });

  it("is not found without permission to manage users", async () => {
    const { org } = await setupOrg();
    const reader = await member(org.id);
    await assign({ org: org.id, role: builtInRole("platform:auditor"), user: reader.id });
    const target = await member(org.id);
    expect(
      await code(suspendMember(accessFor(setup, reader, org.id), { userId: String(target.id), base: "active" })),
    ).toBe("not-found");
  });
});
