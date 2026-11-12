/** US7: provisioning people and teams through SCIM (FR-019, FR-020, SC-008). */
import { describe, expect, it } from "vitest";

import { createScimToken, revokeScimToken } from "../../../src/server/auth/admin.ts";
import { resolveSessionIdentity } from "../../../src/server/auth/identity.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { factories, outcome, PG, type Row } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { BASE_URL, browser, createTestAuth, type TestAuth } from "./helpers.ts";
import { scimClient } from "./scim-helpers.ts";

const PASSWORD = "correct horse battery staple";

describe("SCIM", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const admin = (setup: TestAuth) => ({ db: internalsOf(setup.auth).environment.db, baseURL: BASE_URL });

  // Each org verifies its own domain, since SCIM provisions only people in the org's verified domains.
  async function connected(setup: TestAuth) {
    const org: Row = await make.org();
    const domain = `scim-${String(org.id).slice(-12)}.example.com`;
    await database().query(
      "insert into core_platform.org_domains (id, org_id, domain, verification_token, verified_at) values (gen_random_uuid(), $1, $2, $3, now())",
      [org.id, domain, `token-${domain}`],
    );
    const { id, token, baseUrl } = await createScimToken(admin(setup), { orgId: String(org.id), name: "Okta" });
    const mail = (local: string) => `${local}@${domain}`;
    return { org, domain, mail, tokenId: id, token, baseUrl, client: scimClient(setup.auth, token) };
  }
  const userIdOf = async (email: string) =>
    String(
      (await database().query<{ id: string }>("select id from core_platform.users where email = $1", [email]))[0]?.id,
    );
  const membership = (orgId: unknown, email: string) =>
    database().query<{ status: string }>(
      "select m.status from core_platform.org_members m join core_platform.users u on u.id = m.user_id where m.org_id = $1 and u.email = $2",
      [orgId, email],
    );

  it("prints a base URL under the versioned API, and stores only a hash of the token", async () => {
    const setup = createTestAuth(database());
    const { tokenId, token, baseUrl } = await connected(setup);
    expect(baseUrl).toBe(`${BASE_URL}/api/core-platform/v1/scim/v2`);
    expect(token).toMatch(/^scim_[a-z0-9]{8}_[A-Za-z0-9]{32}$/);
    const [row] = await database().query<{ token_hash: string }>(
      "select token_hash from core_platform.scim_tokens where id = $1",
      [tokenId],
    );
    expect(row?.token_hash).not.toContain(token);
  });

  describe("users", () => {
    it("creating one gives an org member with no role assignments, and updates change the name", async () => {
      const setup = createTestAuth(database());
      const { org, client, mail } = await connected(setup);
      const created = await client.createUser(mail("new-hire"));
      expect(created.status).toBe(201);
      expect(await membership(org.id, mail("new-hire"))).toEqual([{ status: "active" }]);
      const userId = await userIdOf(mail("new-hire"));
      expect(
        await database().query("select 1 from core_platform.role_assignments where user_id = $1", [userId]),
      ).toEqual([]);

      const updated = await client.call("PATCH", `/Users/${created.body.id}`, {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
        Operations: [{ op: "replace", value: { displayName: "Renamed Person" } }],
      });
      expect(updated.status).toBe(200);
      const [user] = await database().query<{ name: string }>("select name from core_platform.users where id = $1", [
        userId,
      ]);
      expect(user?.name).toBe("Renamed Person");
    });

    it("deactivating one ends the membership, the org on their sessions and their personal tokens, at once (SC-008)", async () => {
      const setup = createTestAuth(database());
      const { org, client, mail } = await connected(setup);
      const created = await client.createUser(mail("leaver"));
      const userId = await userIdOf(mail("leaver"));
      await database().query("update core_platform.users set email_verified = true where id = $1", [userId]);
      await database().query(
        `insert into core_platform.api_keys (id, org_id, user_id, name, key_prefix, key_hash, expires_at)
         values (gen_random_uuid(), $1, $2, 'CLI', 'acp_leaver01', $3, now() + interval '10 days')`,
        [org.id, userId, "b".repeat(64)],
      );
      await database().query(
        `insert into core_platform.sessions (id, user_id, token, expires_at, active_org_id) values (gen_random_uuid(), $1, $2, now() + interval '1 day', $3)`,
        [userId, `session-${userId}`, org.id],
      );

      const started = Date.now();
      expect((await client.setActive(String(created.body.id), false)).status).toBe(200);
      expect(Date.now() - started).toBeLessThan(60_000);
      expect(await membership(org.id, mail("leaver"))).toEqual([]);
      expect(await database().query("select 1 from core_platform.api_keys where user_id = $1", [userId])).toEqual([]);
      // The plugin ends their sessions; any left have no current org here.
      expect(
        await database().query("select 1 from core_platform.sessions where user_id = $1 and active_org_id = $2", [
          userId,
          org.id,
        ]),
      ).toEqual([]);
      const [record] = await database().query(
        "select 1 from core_platform.audit_log where action = 'platform:scim:user-deactivated' and org_id = $1",
        [org.id],
      );
      expect(record).toBeDefined();
    });

    it("allows removing the org's last administrator, because the identity provider decides, and audits it", async () => {
      const setup = createTestAuth(database());
      const { org, client, mail } = await connected(setup);
      const created = await client.createUser(mail("last-admin"));
      const userId = await userIdOf(mail("last-admin"));
      const role = await make.role(org.id, { name: "Org admin" });
      await make.insert("role_assignments", {
        id: crypto.randomUUID(),
        org_id: org.id,
        role_id: role.id,
        principal_type: "user",
        user_id: userId,
      });
      expect((await client.call("DELETE", `/Users/${created.body.id}`)).status).toBe(204);
      expect(
        await database().query("select 1 from core_platform.role_assignments where user_id = $1", [userId]),
      ).toEqual([]);
      const records = await database().query(
        "select details from core_platform.audit_log where action = 'platform:scim:user-deactivated' and org_id = $1",
        [org.id],
      );
      expect(records).toHaveLength(1);
    });

    it("links an existing person only for an email in the org's verified domains", async () => {
      const setup = createTestAuth(database());
      const { org, client } = await connected(setup);
      const existing = browser(setup.auth);
      await existing.post("/sign-up/email", { email: "already@other.example.org", password: PASSWORD });
      const response = await client.createUser("already@other.example.org");
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await membership(org.id, "already@other.example.org")).toEqual([]);
    });

    it("refuses anyone outside the org's verified domains, so it can't own and later take over their account", async () => {
      const setup = createTestAuth(database());
      const { org, client } = await connected(setup);
      const refused = await client.createUser("not-yet-signed-up@partner.example.org");
      expect(refused.status).toBe(400);
      expect(refused.body).toMatchObject({ scimType: "invalidValue", detail: expect.stringContaining("verified") });
      expect(await userIdOf("not-yet-signed-up@partner.example.org")).toBe("undefined");
      expect(await membership(org.id, "not-yet-signed-up@partner.example.org")).toEqual([]);
    });

    it("can't move someone's email out of the org's verified domains", async () => {
      const setup = createTestAuth(database());
      const { client, mail, domain } = await connected(setup);
      const created = await client.createUser(mail("mover"));
      const userId = await userIdOf(mail("mover"));
      const emailOf = async () =>
        (await database().query<{ email: string }>("select email from core_platform.users where id = $1", [userId]))[0]
          ?.email;
      const replace = (email: string) =>
        client.call("PATCH", `/Users/${created.body.id}`, {
          schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
          Operations: [{ op: "replace", value: { userName: email, emails: [{ value: email, primary: true }] } }],
        });
      const put = (email: string) =>
        client.call("PUT", `/Users/${created.body.id}`, {
          schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
          userName: email,
          externalId: `ext-${mail("mover")}`,
          name: { givenName: "Scim", familyName: "Person" },
          emails: [{ value: email, primary: true }],
          active: true,
        });

      expect((await replace("attacker@evil.example.net")).status).toBe(400);
      expect((await put("attacker@evil.example.net")).status).toBe(400);
      expect(await emailOf()).toBe(mail("mover"));
      // Within the org's domains, a change is the identity provider's to make.
      expect((await replace(`renamed@${domain}`)).status).toBe(200);
      expect(await emailOf()).toBe(`renamed@${domain}`);
    });

    it("can't be created without a verified domain", async () => {
      const setup = createTestAuth(database());
      const org = await make.org();
      expect(await outcome(createScimToken(admin(setup), { orgId: String(org.id), name: "Okta" }))).toBe("invalid");
      await database().query(
        "insert into core_platform.org_domains (id, org_id, domain, verification_token) values (gen_random_uuid(), $1, $2, $3)",
        [org.id, `pending-${String(org.id).slice(-12)}.example.com`, "token-pending-domain"],
      );
      expect(await outcome(createScimToken(admin(setup), { orgId: String(org.id), name: "Okta" }))).toBe("invalid");
    });
  });

  describe("groups", () => {
    it("become teams with matching members and no role assignments, and a rename updates the same team", async () => {
      const setup = createTestAuth(database());
      const { org, client, mail } = await connected(setup);
      const ada = await client.createUser(mail("ada"));
      const bo = await client.createUser(mail("bo"));
      const group = await client.createGroup("Analysts", [String(ada.body.id)]);
      expect(group.status).toBe(201);
      const teamOf = () =>
        database().query<{ id: string; name: string }>(
          "select t.id, t.name from core_platform.teams t join core_platform.team_scim_links l on l.team_id = t.id where l.scim_group_id = $1",
          [group.body.id],
        );
      const [team] = await teamOf();
      expect(team?.name).toBe("Analysts");
      const members = async () =>
        (
          await database().query<{ email: string }>(
            "select u.email from core_platform.team_members m join core_platform.users u on u.id = m.user_id where m.team_id = $1 order by 1",
            [team?.id],
          )
        ).map((row) => row.email);
      expect(await members()).toEqual([mail("ada")]);
      expect(
        await database().query("select 1 from core_platform.role_assignments where team_id = $1", [team?.id]),
      ).toEqual([]);

      await client.addMembers(String(group.body.id), [String(bo.body.id)]);
      expect(await members()).toEqual([mail("ada"), mail("bo")]);
      await client.renameGroup(String(group.body.id), "Data analysts");
      expect(await teamOf()).toEqual([{ id: team?.id, name: "Data analysts" }]);
      expect(
        await database().query("select 1 from core_platform.teams where org_id = $1 and removed_at is null", [org.id]),
      ).toHaveLength(1);
    });

    it("can't be linked to another org's SCIM connection, by the database", async () => {
      const setup = createTestAuth(database());
      const { tokenId } = await connected(setup);
      const other = await make.org();
      const team = await make.team(other.id);
      expect(
        await outcome(
          make.insert("team_scim_links", {
            team_id: team.id,
            org_id: other.id,
            scim_token_id: tokenId,
            scim_group_id: "g-1",
          }),
        ),
      ).toBe(PG.foreignKeyViolation);
    });
  });

  describe("tokens", () => {
    it("refuse another org's resources, and a revoked token gets 401", async () => {
      const setup = createTestAuth(database());
      const first = await connected(setup);
      const second = await connected(setup);
      const ada = await first.client.createUser(first.mail("ada-first"));
      expect((await second.client.call("GET", `/Users/${ada.body.id}`)).status).toBe(404);
      const listed = await second.client.call("GET", "/Users");
      expect(JSON.stringify(listed.body)).not.toContain(first.mail("ada-first"));

      await revokeScimToken(admin(setup), { orgId: String(first.org.id), id: first.tokenId });
      expect((await first.client.call("GET", "/Users")).status).toBe(401);
      expect(
        (await scimClient(setup.auth, "scim_aaaaaaaa_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb").call("GET", "/Users")).status,
      ).toBe(401);
    });
  });

  it("records each provisioning change once, with the org and the token, and never the token itself", async () => {
    const setup = createTestAuth(database());
    const { org, token, tokenId, client, mail } = await connected(setup);
    const ada = await client.createUser(mail("audit-ada"));
    await client.createGroup("Auditors", [String(ada.body.id)]);
    await client.setActive(String(ada.body.id), false);
    const rows = await database().query<{ action: string; details: { scimTokenId?: string } }>(
      "select action, details from core_platform.audit_log where org_id = $1 and action like 'platform:scim:%' order by id",
      [org.id],
    );
    expect(rows.map((row) => row.action)).toEqual([
      "platform:scim:token-created",
      "platform:scim:user-provisioned",
      "platform:scim:group-synced",
      // Deactivation also takes them off the team, which the deactivation record covers.
      "platform:scim:user-deactivated",
    ]);
    expect(rows.slice(1).every((row) => row.details.scimTokenId === tokenId)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("provisioned people sign in through SSO, with no other way in", async () => {
    const setup = createTestAuth(database());
    const { client, mail } = await connected(setup);
    await client.createUser(mail("no-password"));
    const attempt = await browser(setup.auth).post("/sign-in/email", {
      email: mail("no-password"),
      password: PASSWORD,
    });
    expect(attempt.status).toBe(401);
    expect(await resolveSessionIdentity(setup.auth, browser(setup.auth).headers())).toBeNull();
  });
});
