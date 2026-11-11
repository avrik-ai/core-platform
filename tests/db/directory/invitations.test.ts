/**
 * Invitations (005 tasks T014 and T025; research R4 to R6): sending, limits, replacing, resending, revoking, accepting
 * with re-checked roles, App invitations, and the same "invalid" answer for every link that isn't pending.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import {
  acceptInvitation,
  getInvitation,
  inviteMembers,
  resendInvitation,
  revokeInvitation,
} from "../../../src/server/directory/invitations.ts";
import { browser } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  accessFor,
  auditActions,
  builtInRole,
  createTestDirectory,
  identityFor,
  inviteToken,
  project,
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

describe("invitations", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestDirectory;

  beforeAll(async () => {
    setup = createTestDirectory(database());
    await setup.authz.syncBuiltIns();
  });

  /** An org with an Org Owner (the user), two Apps with demo on, and a fresh address to invite. */
  async function setupOrg() {
    const { org, user, appA, appB } = await world();
    for (const app of [appA, appB]) {
      await database().query(`update core_platform.apps set enabled_modules = '["demo"]' where id = $1`, [app.id]);
    }
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    const owner = accessFor(setup, user, org.id);
    return { org, owner, user, appA, appB };
  }

  async function signUp(email: string, verified = true) {
    return make.user({ email, email_verified: verified });
  }

  const freshEmail = () => `invitee-${Math.random().toString(36).slice(2)}@example.com`;

  it("sends one email per address, storing only a hash of the link", async () => {
    const { org, owner, appA } = await setupOrg();
    const a = freshEmail();
    const b = freshEmail();
    const results = await inviteMembers(owner, {
      emails: [a, ` ${b.toUpperCase()} `],
      roles: [{ roleId: builtInRole("demo:viewer"), appId: String(appA.id) }],
      message: "Welcome",
    });
    expect(results.map((result) => result.outcome)).toEqual(["invited", "invited"]);
    const token = inviteToken(setup.mail, a);
    const stored = await database().query(
      "select token_hash, email_key from core_platform.invitations where org_id = $1",
      [org.id],
    );
    expect(stored.map((row) => row.token_hash)).not.toContain(token);
    expect(stored.map((row) => row.email_key).sort()).toEqual([a, b].sort());
    expect(setup.mail.lastTo(b)?.text).toContain("Welcome");
    expect(await auditActions(database, org.id)).toEqual(
      expect.arrayContaining(["platform:invitation:sent", "platform:invitation:sent"]),
    );
  });

  it("accepts with the invited verified address, giving exactly the roles", async () => {
    const { org, owner, appA, appB } = await setupOrg();
    const email = freshEmail();
    await inviteMembers(owner, {
      emails: [email],
      roles: [{ roleId: builtInRole("demo:viewer"), appId: String(appA.id) }],
    });
    const person = await signUp(email);
    const result = await acceptInvitation(sessionFor(person), setup.directory, inviteToken(setup.mail, email));
    expect(result).toEqual({ orgId: String(org.id), appId: String(appA.id), skippedRoles: 0 });
    const access = accessFor(setup, person, org.id);
    expect(await access.check("demo:project:read", project("p1", appA.id))).toBe(true);
    expect(await access.check("demo:project:read", project("p2", appB.id))).toBe(false);
    expect(await access.check("demo:project:update", project("p1", appA.id))).toBe(false);
    expect(await auditActions(database, org.id)).toContain("platform:invitation:accepted");
  });

  it("gives the same invalid answer for used, revoked, replaced and expired links", async () => {
    const { owner } = await setupOrg();
    const used = freshEmail();
    await inviteMembers(owner, { emails: [used], roles: [] });
    const usedToken = inviteToken(setup.mail, used);
    await acceptInvitation(sessionFor(await signUp(used)), setup.directory, usedToken);

    const revoked = freshEmail();
    const [sent] = await inviteMembers(owner, { emails: [revoked], roles: [] });
    await revokeInvitation(owner, { id: String(sent?.invitationId) });

    const replaced = freshEmail();
    await inviteMembers(owner, { emails: [replaced], roles: [] });
    const firstToken = inviteToken(setup.mail, replaced);
    expect((await inviteMembers(owner, { emails: [replaced], roles: [] }))[0]?.outcome).toBe("replaced");

    const expired = freshEmail();
    const [late] = await inviteMembers(owner, { emails: [expired], roles: [] });
    await database().query(
      "update core_platform.invitations set created_at = now() - interval '8 days', expires_at = now() - interval '1 day' where id = $1",
      [late?.invitationId],
    );

    for (const token of [
      usedToken,
      inviteToken(setup.mail, revoked),
      firstToken,
      inviteToken(setup.mail, expired),
      "nope",
    ]) {
      expect(await getInvitation(setup.directory, token)).toEqual({ status: "invalid" });
      expect(await code(acceptInvitation(sessionFor(await signUp(freshEmail())), setup.directory, token))).toBe(
        "invalid",
      );
    }
  });

  it("records an expired invitation once, the first time it's seen", async () => {
    const { org, owner } = await setupOrg();
    const email = freshEmail();
    const [sent] = await inviteMembers(owner, { emails: [email], roles: [] });
    await database().query(
      "update core_platform.invitations set created_at = now() - interval '8 days', expires_at = now() - interval '1 day' where id = $1",
      [sent?.invitationId],
    );
    const token = inviteToken(setup.mail, email);
    await getInvitation(setup.directory, token);
    await getInvitation(setup.directory, token);
    expect(
      (await auditActions(database, org.id)).filter((action) => action === "platform:invitation:expired"),
    ).toHaveLength(1);
  });

  it("refuses another address and unverified addresses, naming the invited one", async () => {
    const { owner } = await setupOrg();
    const email = freshEmail();
    await inviteMembers(owner, { emails: [email], roles: [] });
    const token = inviteToken(setup.mail, email);
    const other = await signUp(freshEmail());
    await expect(acceptInvitation(sessionFor(other), setup.directory, token)).rejects.toThrow(email);
    const unverified = await signUp(email, false);
    expect(await code(acceptInvitation(sessionFor(unverified), setup.directory, token))).toBe("invalid");
  });

  it("joins with no access when the invitation carries no roles", async () => {
    const { org, owner, appA } = await setupOrg();
    const email = freshEmail();
    await inviteMembers(owner, { emails: [email], roles: [] });
    const person = await signUp(email);
    await acceptInvitation(sessionFor(person), setup.directory, inviteToken(setup.mail, email));
    expect(await accessFor(setup, person, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
  });

  it("skips roles that were removed or that the inviter can no longer grant", async () => {
    const { org, user: ownerUser, appA, appB } = await setupOrg();
    const admin = await make.user();
    await make.orgMember(org.id, admin.id);
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: admin.id });
    await assign({ org: org.id, role: builtInRole("demo:editor"), user: admin.id });
    const adminAccess = accessFor(setup, admin, org.id);
    const email = freshEmail();
    await inviteMembers(adminAccess, {
      emails: [email],
      roles: [
        { roleId: builtInRole("demo:viewer"), appId: String(appA.id) },
        { roleId: builtInRole("demo:viewer"), appId: String(appB.id) },
      ],
    });
    // The admin loses demo:editor, so can't grant the viewer role any more; App B is removed meanwhile.
    await database().query("delete from core_platform.role_assignments where user_id = $1 and role_id = $2", [
      admin.id,
      builtInRole("demo:editor"),
    ]);
    await database().query("update core_platform.apps set removed_at = now() where id = $1", [appB.id]);
    const person = await signUp(email);
    const result = await acceptInvitation(sessionFor(person), setup.directory, inviteToken(setup.mail, email));
    expect(result.skippedRoles).toBe(2);
    const [row] = await database().query("select skipped_roles from core_platform.invitations where email_key = $1", [
      email,
    ]);
    expect(((row?.skipped_roles ?? []) as { reason: string }[]).map((entry) => entry.reason).sort()).toEqual([
      "app-removed",
      "not-grantable",
    ]);
    void ownerUser;
  });

  it("grants every role for an invitation the CLI created", async () => {
    const { org, appA } = await setupOrg();
    const email = freshEmail();
    await database().query(
      `insert into core_platform.invitations (id, org_id, email, email_key, roles, token_hash, expires_at)
       values (gen_random_uuid(), $1, $2, $2, $3, encode(sha256('cli-token'::bytea), 'hex'), now() + interval '7 days')`,
      [org.id, email, JSON.stringify([{ roleId: builtInRole("demo:viewer"), appId: String(appA.id) }])],
    );
    const person = await signUp(email);
    expect((await acceptInvitation(sessionFor(person), setup.directory, "cli-token")).skippedRoles).toBe(0);
  });

  it("refuses roles the inviter couldn't assign directly", async () => {
    const { org, appA } = await setupOrg();
    const admin = await make.user();
    await make.orgMember(org.id, admin.id);
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: admin.id });
    expect(
      await code(
        inviteMembers(accessFor(setup, admin, org.id), {
          emails: [freshEmail()],
          roles: [{ roleId: builtInRole("demo:admin"), appId: String(appA.id) }],
        }),
      ),
    ).toBe("escalation");
  });

  it("is not found without permission to manage users", async () => {
    const { org } = await setupOrg();
    const member = await make.user();
    await make.orgMember(org.id, member.id);
    const access = accessFor(setup, member, org.id);
    expect(await code(inviteMembers(access, { emails: [freshEmail()], roles: [] }))).toBe("not-found");
  });

  it("enforces the pending and hourly limits", async () => {
    const { org, owner } = await setupOrg();
    await database().query(
      `insert into core_platform.invitations (id, org_id, email, email_key, token_hash, expires_at)
       select gen_random_uuid(), $1::uuid, 'bulk-' || g || '@example.com', 'bulk-' || g || '@example.com',
         encode(sha256(($1::text || g)::bytea), 'hex'), now() + interval '7 days'
       from generate_series(1, 1000) g`,
      [org.id],
    );
    expect(await code(inviteMembers(owner, { emails: [freshEmail()], roles: [] }))).toBe("limit");

    const next = await setupOrg();
    await database().query(
      `insert into core_platform.invitations (id, org_id, email, email_key, invited_by, token_hash, expires_at, revoked_at, revoked_by)
       select gen_random_uuid(), $1::uuid, 'hour-' || g || '@example.com', 'hour-' || g || '@example.com', $2::uuid,
         encode(sha256(($1::text || 'h' || g)::bytea), 'hex'), now() + interval '7 days', now(), $2::uuid
       from generate_series(1, 100) g`,
      [next.org.id, next.user.id],
    );
    expect(await code(inviteMembers(next.owner, { emails: [freshEmail()], roles: [] }))).toBe("limit");
  });

  it("keeps the invitation and marks it when the email can't be sent, until a resend works", async () => {
    const { owner } = await setupOrg();
    const email = freshEmail();
    setup.mail.failNext();
    const [sent] = await inviteMembers(owner, { emails: [email], roles: [] });
    expect(sent?.emailFailed).toBe(true);
    const resent = await resendInvitation(owner, { id: String(sent?.invitationId) });
    expect(resent.emailFailed).toBe(false);
    const [row] = await database().query("select email_failed_at from core_platform.invitations where id = $1", [
      sent?.invitationId,
    ]);
    expect(row?.email_failed_at).toBeNull();
  });

  it("refuses suspended members and reports active ones", async () => {
    const { org, owner } = await setupOrg();
    const active = await make.user();
    const suspended = await make.user();
    await make.orgMember(org.id, active.id);
    await make.orgMember(org.id, suspended.id, { status: "suspended" });
    const results = await inviteMembers(owner, { emails: [String(active.email), String(suspended.email)], roles: [] });
    expect(results.map((result) => result.outcome)).toEqual(["already-member", "reactivate-first"]);
  });

  it("lets an invited address sign up when self sign-up is off, and nobody else (FR-004)", async () => {
    const closed = createTestDirectory(database(), {}, { selfSignUp: false });
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    const email = freshEmail();
    await inviteMembers(accessFor(closed, user, org.id), { emails: [email], roles: [] });
    const token = inviteToken(closed.mail, email);
    const signUp = (address: string, headers: Record<string, string> = {}) =>
      browser(closed.directory.auth).post(
        "/sign-up/email",
        { email: address, password: "correct horse battery staple", name: "Invitee" },
        { headers },
      );
    expect((await signUp(email)).status).toBe(403);
    expect((await signUp(freshEmail(), { "x-core-platform-invitation": token })).status).toBe(403);
    expect((await signUp(email, { "x-core-platform-invitation": "wrong" })).status).toBe(403);
    expect((await signUp(email, { "x-core-platform-invitation": token })).status).toBe(200);
  });

  describe("from an App's Members tab (FR-001a)", () => {
    async function appAdmin() {
      const world = await setupOrg();
      const admin = await make.user();
      await make.orgMember(world.org.id, admin.id);
      await assign({ org: world.org.id, role: builtInRole("platform:app-admin"), user: admin.id, app: world.appA.id });
      await assign({ org: world.org.id, role: builtInRole("demo:admin"), user: admin.id, app: world.appA.id });
      return { ...world, admin, access: accessFor(setup, admin, world.org.id) };
    }

    it("invites with roles in the App only, and the person joins with only those", async () => {
      const { org, appA, appB, access } = await appAdmin();
      const email = freshEmail();
      const [result] = await inviteMembers(access, {
        appId: String(appA.id),
        emails: [email],
        roles: [{ roleId: builtInRole("demo:editor"), appId: String(appA.id) }],
      });
      expect(result?.outcome).toBe("invited");
      const person = await signUp(email);
      await acceptInvitation(identityFor(person, org.id), setup.directory, inviteToken(setup.mail, email));
      const joined = accessFor(setup, person, org.id);
      expect(await joined.check("demo:project:update", project("p1", appA.id))).toBe(true);
      expect(await joined.check("demo:project:read", project("p1", appB.id))).toBe(false);
    });

    it("refuses org-wide roles, other Apps' roles and no roles", async () => {
      const { appA, appB, access } = await appAdmin();
      const appId = String(appA.id);
      expect(
        await code(
          inviteMembers(access, {
            appId,
            emails: [freshEmail()],
            roles: [{ roleId: builtInRole("demo:viewer"), appId: null }],
          }),
        ),
      ).toBe("invalid");
      expect(
        await code(
          inviteMembers(access, {
            appId,
            emails: [freshEmail()],
            roles: [{ roleId: builtInRole("demo:viewer"), appId: String(appB.id) }],
          }),
        ),
      ).toBe("escalation");
      expect(await code(inviteMembers(access, { appId, emails: [freshEmail()], roles: [] }))).toBe("invalid");
      expect(
        await code(
          inviteMembers(access, {
            appId: String(appB.id),
            emails: [freshEmail()],
            roles: [{ roleId: builtInRole("demo:viewer"), appId: String(appB.id) }],
          }),
        ),
      ).toBe("not-found");
    });

    it("adds an existing member directly and refuses a suspended one", async () => {
      const { org, appA, access } = await appAdmin();
      const member = await make.user();
      const suspended = await make.user();
      await make.orgMember(org.id, member.id);
      await make.orgMember(org.id, suspended.id, { status: "suspended" });
      const results = await inviteMembers(access, {
        appId: String(appA.id),
        emails: [String(member.email), String(suspended.email)],
        roles: [{ roleId: builtInRole("demo:viewer"), appId: String(appA.id) }],
      });
      expect(results.map((result) => result.outcome)).toEqual(["added-to-app", "reactivate-first"]);
      expect(await accessFor(setup, member, org.id).check("demo:project:read", project("p1", appA.id))).toBe(true);
    });
  });
});
