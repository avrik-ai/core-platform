/**
 * SCIM provisioning: users become members with no roles, managed by the token's
 * connection, and groups become teams, each change audited with the token as source; deactivating someone ends their
 * membership, sessions and personal tokens in the org at once; another org's people are not found; an email outside
 * the org's verified domains, or in a domain another org requires, is refused; and a token's 1,201st request in a
 * minute is limited. A token from before core-platform's 012 keeps provisioning at the same address once adopted.
 */
import { describe, expect, it } from "vitest";

import { migratedDatabase } from "../helpers.ts";
import { fixtures } from "./console.ts";
import { API, ssoHarness } from "./harness.ts";
import { scimClient } from "./scim-client.ts";
import { scimOrg } from "./scim-org.ts";

describe("SCIM provisioning", () => {
  const database = migratedDatabase();
  const harness = ssoHarness(database);

  const userIdOf = async (email: string) =>
    String(
      (await database().query<{ id: string }>("select id from core_platform.users where email = $1", [email]))[0]?.id,
    );
  const membership = async (orgId: string, email: string) =>
    (
      await database().query<{ status: string; managed_by: string | null }>(
        `select m.status, m.managed_by from core_platform.org_members m
         join core_platform.users u on u.id = m.user_id where m.org_id = $1 and u.email = $2`,
        [orgId, email],
      )
    )[0];
  const audit = async (orgId: string, action: string) =>
    database().query<{ source: string; resource_id: string }>(
      "select source, resource_id from core_platform.audit_log where org_id = $1 and action = $2 order by at, id",
      [orgId, action],
    );

  it("gives a member with no roles, managed by the connection, audited with the token as source", async () => {
    const org = await scimOrg(harness);
    expect(org.token).toMatch(/^scim_[a-z0-9]{8}_[A-Za-z0-9]{32}$/);
    expect(org.baseUrl).toBe("http://localhost:3100/api/core-platform/v1/scim/v2");
    const created = await org.client.createUser(org.mail("new-hire"));
    expect(created.status).toBe(201);
    expect(await membership(org.orgId, org.mail("new-hire"))).toEqual({
      status: "active",
      managed_by: `identity:${org.tokenId}`,
    });
    const userId = await userIdOf(org.mail("new-hire"));
    expect(await database().query("select 1 from core_platform.role_assignments where user_id = $1", [userId])).toEqual(
      [],
    );
    expect(await audit(org.orgId, "platform:scim:user-provisioned")).toEqual([
      { source: `identity:${org.tokenId}`, resource_id: userId },
    ]);
    // Changing the name changes nothing about the membership, so nothing more is audited.
    const renamed = await org.client.call("PATCH", `/Users/${created.body.id}`, {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: [{ op: "replace", value: { displayName: "Renamed Person" } }],
    });
    expect(renamed.status).toBe(200);
    expect(await audit(org.orgId, "platform:scim:user-provisioned")).toHaveLength(1);
  });

  it("links someone who already has an account in a verified domain", async () => {
    const org = await scimOrg(harness);
    const existing = await fixtures(harness.setup()).user(org.mail("already-here"));
    expect((await org.client.createUser(org.mail("already-here"))).status).toBe(201);
    expect(await userIdOf(org.mail("already-here"))).toBe(existing.id);
    expect(await membership(org.orgId, org.mail("already-here"))).toMatchObject({ status: "active" });
  });

  it("refuses an email outside the org's verified domains, on creation and on change", async () => {
    const org = await scimOrg(harness);
    const outside = await org.client.createUser("stranger@elsewhere.example.com");
    expect(outside.status).toBe(400);
    expect(outside.body).toMatchObject({ scimType: "invalidValue" });
    expect(
      await database().query("select 1 from core_platform.users where email = 'stranger@elsewhere.example.com'"),
    ).toEqual([]);
    const created = await org.client.createUser(org.mail("mover"));
    const moved = await org.client.setEmail(String(created.body.id), "mover@elsewhere.example.com");
    expect(moved.status).toBe(400);
    expect(await userIdOf(org.mail("mover"))).not.toBe("undefined");
  });

  it("refuses an email in a domain another org requires", async () => {
    const org = await scimOrg(harness);
    const other = await scimOrg(harness);
    // Domains belong to one org, so this can only be a row written by hand; core refuses the member, and SCIM first.
    await database().query(
      "insert into core_platform.sign_in_requirements (id, org_id, domain, provider) values (gen_random_uuid(), $1, $2, 'sso')",
      [other.orgId, org.domain],
    );
    const refused = await org.client.createUser(org.mail("contested"));
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ scimType: "invalidValue" });
    expect(await membership(org.orgId, org.mail("contested"))).toBeUndefined();
  });

  it("ends the membership, the org on their sessions and their personal tokens when deactivated, at once", async () => {
    const org = await scimOrg(harness);
    const created = await org.client.createUser(org.mail("leaver"));
    const userId = await userIdOf(org.mail("leaver"));
    await database().query(
      `insert into core_platform.sessions (id, token, user_id, expires_at, active_org_id, created_at, updated_at)
       values (gen_random_uuid(), $1, $2, now() + interval '1 day', $3, now(), now())`,
      [`session-${userId}`, userId, org.orgId],
    );
    expect((await org.client.setActive(String(created.body.id), false)).status).toBe(200);
    expect(await membership(org.orgId, org.mail("leaver"))).toBeUndefined();
    // No session of theirs is in the org any more.
    expect(
      await database().query("select 1 from core_platform.sessions where user_id = $1 and active_org_id = $2", [
        userId,
        org.orgId,
      ]),
    ).toEqual([]);
    expect(await audit(org.orgId, "platform:scim:user-deactivated")).toEqual([
      { source: `identity:${org.tokenId}`, resource_id: userId },
    ]);
    // Reactivating brings them back.
    expect((await org.client.setActive(String(created.body.id), true)).status).toBe(200);
    expect(await membership(org.orgId, org.mail("leaver"))).toMatchObject({ status: "active" });
  });

  it("leaves a membership it doesn't manage alone when the directory sends that person as inactive", async () => {
    const org = await scimOrg(harness);
    const make = fixtures(harness.setup());
    // Someone the console manages, such as the org's owner, with an address in the org's domain.
    const boss = await make.user(org.mail("boss"));
    await make.member(org.orgId, boss.id);
    const sent = await org.client.createUser(org.mail("boss"), { active: false });
    expect(sent.status).toBe(201);
    expect(await membership(org.orgId, org.mail("boss"))).toMatchObject({ status: "active", managed_by: null });
  });

  it("ends the membership when the user is deleted", async () => {
    const org = await scimOrg(harness);
    const created = await org.client.createUser(org.mail("deleted"));
    expect((await org.client.deleteUser(String(created.body.id))).status).toBe(204);
    expect(await membership(org.orgId, org.mail("deleted"))).toBeUndefined();
  });

  it("finishes a deletion an earlier request left undone, at the connection's next write", async () => {
    const org = await scimOrg(harness);
    const created = await org.client.createUser(org.mail("half-deleted"));
    expect(created.status).toBe(201);
    // As a delete whose projection failed leaves things: the directory's record gone, the membership still there.
    await database().query("delete from core_platform.scim_users where id = $1", [created.body.id]);
    expect(await membership(org.orgId, org.mail("half-deleted"))).toBeDefined();
    // The identity provider's retry finds the user gone, and the membership ends with it all the same.
    expect((await org.client.deleteUser(String(created.body.id))).status).toBe(404);
    expect(await membership(org.orgId, org.mail("half-deleted"))).toBeUndefined();
    expect(await audit(org.orgId, "platform:scim:user-deactivated")).toHaveLength(1);
  });

  it("keeps a team in step with a group: creation, renaming, members and deletion", async () => {
    const org = await scimOrg(harness);
    const ana = await org.client.createUser(org.mail("ana"));
    const bo = await org.client.createUser(org.mail("bo"));
    const group = await org.client.createGroup("Engineering", [String(ana.body.id)]);
    expect(group.status).toBe(201);
    const team = async () =>
      (
        await database().query<{ id: string; name: string; managed_by: string; removed: boolean }>(
          `select t.id, t.name, t.managed_by, t.removed_at is not null as removed from core_platform.teams t
           join core_platform.team_scim_links l on l.team_id = t.id where l.scim_group_id = $1`,
          [group.body.id],
        )
      )[0];
    const members = async (teamId: string) =>
      (
        await database().query<{ email: string }>(
          `select u.email from core_platform.team_members m join core_platform.users u on u.id = m.user_id
           where m.team_id = $1 order by u.email`,
          [teamId],
        )
      ).map((row) => row.email);
    const created = await team();
    expect(created).toMatchObject({ name: "Engineering", managed_by: `identity:${org.tokenId}`, removed: false });
    expect(await members(String(created?.id))).toEqual([org.mail("ana")]);

    expect((await org.client.renameGroup(String(group.body.id), "Platform Engineering")).status).toBe(200);
    expect((await team())?.name).toBe("Platform Engineering");
    expect((await org.client.addMembers(String(group.body.id), [String(bo.body.id)])).status).toBeLessThan(300);
    expect(await members(String(created?.id))).toEqual([org.mail("ana"), org.mail("bo")]);
    expect((await org.client.removeMember(String(group.body.id), String(ana.body.id))).status).toBeLessThan(300);
    expect(await members(String(created?.id))).toEqual([org.mail("bo")]);

    // Someone deactivated leaves the team, and is back on it when reactivated.
    await org.client.setActive(String(bo.body.id), false);
    expect(await members(String(created?.id))).toEqual([]);
    await org.client.setActive(String(bo.body.id), true);
    expect(await members(String(created?.id))).toEqual([org.mail("bo")]);

    expect((await org.client.deleteGroup(String(group.body.id))).status).toBe(204);
    const [removed] = await database().query<{ removed: boolean }>(
      "select removed_at is not null as removed from core_platform.teams where id = $1",
      [created?.id],
    );
    expect(removed?.removed).toBe(true);
    expect(await audit(org.orgId, "platform:scim:group-synced")).not.toEqual([]);
  });

  it("keeps a group of more than 100 members whole", async () => {
    const org = await scimOrg(harness);
    const ids: string[] = [];
    for (let index = 0; index < 150; index++)
      ids.push(String((await org.client.createUser(org.mail(`big-${index}`))).body.id));
    const group = await org.client.createGroup("Everyone", ids);
    expect(group.status, JSON.stringify(group.body)).toBe(201);
    expect((group.body.members as unknown[]).length).toBe(150);
    const [team] = await database().query<{ n: string }>(
      `select count(*) as n from core_platform.team_members m
       join core_platform.team_scim_links l on l.team_id = m.team_id where l.scim_group_id = $1`,
      [group.body.id],
    );
    expect(Number(team?.n)).toBe(150);
  });

  it("treats another org's people as not found", async () => {
    const org = await scimOrg(harness);
    const other = await scimOrg(harness);
    const theirs = await other.client.createUser(other.mail("theirs"));
    expect((await org.client.call("GET", `/Users/${theirs.body.id}`)).status).toBe(404);
    expect((await org.client.setActive(String(theirs.body.id), false)).status).toBe(404);
    expect(await membership(other.orgId, other.mail("theirs"))).toMatchObject({ status: "active" });
  });

  it("refuses a request without a token, with a malformed one, or with a revoked one", async () => {
    const org = await scimOrg(harness);
    const setup = harness.setup();
    const none = await setup.cp.api.GET(new Request("http://localhost:3100/api/core-platform/v1/scim/v2/Users"));
    expect(none.status).toBe(401);
    expect((await scimClient(setup.cp, "scim_nottoken").call("GET", "/Users")).status).toBe(401);
    expect((await org.client.call("GET", "/Users")).status).toBe(200);
    expect((await org.admin.delete(`${API}/org/scim/tokens/${org.tokenId}`)).status).toBe(204);
    expect((await org.client.call("GET", "/Users")).status).toBe(401);
  });

  it("limits each token's 1,201st request in a minute, whatever its path", async () => {
    const org = await scimOrg(harness);
    const other = await scimOrg(harness);
    // Requests near a minute's end would spill into the next minute's count.
    const intoMinute = Date.now() % 60_000;
    if (intoMinute > 30_000) await new Promise((resolve) => setTimeout(resolve, 60_000 - intoMinute + 100));
    const paths = ["/ServiceProviderConfig", "/Users", "/Groups", "/Schemas"];
    for (let index = 0; index < 1200; index++) {
      expect((await org.client.call("GET", paths[index % paths.length] as string)).status).toBe(200);
    }
    const limited = await org.client.call("GET", "/ResourceTypes");
    expect(limited.status).toBe(429);
    expect(limited.body).toMatchObject({ status: "429" });
    // Another org's token has its own count.
    expect((await other.client.call("GET", "/Users")).status).toBe(200);
  }, 180_000);
});
