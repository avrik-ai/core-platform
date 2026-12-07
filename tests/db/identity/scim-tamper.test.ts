/**
 * SCIM's copy of an identity provider's directory is sealed (docs/security.md, section 1): a person, group or group
 * membership written, changed, removed or put back with SQL makes nobody a member and puts nobody on a team.
 */
import { describe, expect, it } from "vitest";

import { reconcileOrg } from "../../../src/server/identity/scim/reconcile.ts";
import { parseTrustArgs, runTrustCommand } from "../../../src/tools/trust-cli.ts";
import { migratedDatabase } from "../helpers.ts";
import { tamperAlerts } from "../trust/attacks/support.ts";
import { ssoHarness } from "./harness.ts";
import { type ScimOrg, scimOrg } from "./scim-org.ts";

describe("sealed SCIM directory", () => {
  const database = migratedDatabase();
  const harness = ssoHarness(database);
  const withSql = (text: string, values: unknown[] = []) => database().tamper(text, values, { triggersOff: true });

  const member = async (orgId: string, email: string) =>
    (
      await database().query<{ status: string }>(
        `select m.status from core_platform.org_members m join core_platform.users u on u.id = m.user_id
          where m.org_id = $1 and u.email = $2`,
        [orgId, email],
      )
    )[0];
  const team = async (scimGroupId: string) => {
    const rows = await database().query<{ email: string | null }>(
      `select u.email from core_platform.team_scim_links l
         left join core_platform.team_members m on m.team_id = l.team_id
         left join core_platform.users u on u.id = m.user_id
        where l.scim_group_id = $1 order by u.email`,
      [scimGroupId],
    );
    return rows.flatMap((row) => (row.email ? [row.email] : []));
  };
  async function trust(args: string[]) {
    const lines: string[] = [];
    const command = parseTrustArgs(args, { DATABASE_URL: database().url });
    if ("error" in command) throw new Error(command.error);
    const write = (line: string) => lines.push(line);
    const code = await runTrustCommand(command, { log: write, error: write });
    return { code, output: lines.join("\n") };
  }
  async function person(org: ScimOrg, name: string): Promise<string> {
    const created = await org.client.createUser(org.mail(name));
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return String(created.body.id);
  }
  it("doesn't bring back someone the directory deactivated when their record is made active with SQL", async () => {
    const org = await scimOrg(harness);
    const ana = await person(org, "ana");
    expect(await member(org.orgId, org.mail("ana"))).toMatchObject({ status: "active" });
    expect((await org.client.setActive(ana, false)).status).toBe(200);
    expect(await member(org.orgId, org.mail("ana"))).toBeUndefined();

    await withSql("update core_platform.scim_users set active = true where id = $1", [ana]);
    await reconcileOrg(org.orgId, { apply: true });
    expect(await member(org.orgId, org.mail("ana"))).toBeUndefined();
  });

  it("makes nobody a member through a SCIM user written in with SQL", async () => {
    const org = await scimOrg(harness);
    const other = await scimOrg(harness);
    await person(other, "victim");
    const [victim] = await database().query<{ id: string }>("select id from core_platform.users where email = $1", [
      other.mail("victim"),
    ]);
    // A copy of a genuine record of this connection, pointed at someone else.
    await person(org, "real");
    await withSql(
      `insert into core_platform.scim_users
         select 'forged-' || id, connection_id, provisioning_domain_id, $2, 'forged-' || connection_user_key,
                'forged', 'forged', primary_email, work_email_value_index, email_value_index, display_name,
                formatted_name, given_name, family_name, serialized_emails, serialized_attributes, null, null, true,
                'forged-' || order_key, created_at, updated_at, seal
           from core_platform.scim_users where connection_id = $1`,
      [org.tokenId, victim?.id],
    );
    const report = await reconcileOrg(org.orgId, { apply: true });
    expect(report.changes.filter((change) => change.kind === "add-member")).toEqual([]);
    expect(await member(org.orgId, other.mail("victim"))).toBeUndefined();
    expect(await member(org.orgId, org.mail("real"))).toMatchObject({ status: "active" });
  });

  it("ends the membership of someone whose record was changed with SQL", async () => {
    const org = await scimOrg(harness);
    const bo = await person(org, "bo");
    await withSql("update core_platform.scim_users set display_name = 'Changed' where id = $1", [bo]);
    await reconcileOrg(org.orgId, { apply: true });
    expect(await member(org.orgId, org.mail("bo"))).toBeUndefined();
    expect(await tamperAlerts(database(), { table: "scim_users" })).not.toEqual([]);
  });

  it("puts nobody on a team through a group membership added with SQL", async () => {
    const org = await scimOrg(harness);
    const ana = await person(org, "ana");
    const bo = await person(org, "bo");
    const group = await org.client.createGroup("Engineering", [ana]);
    const groupId = String(group.body.id);
    expect(await team(groupId)).toEqual([org.mail("ana")]);

    await withSql(
      `insert into core_platform.scim_group_members (id, connection_id, group_id, scim_user_id, membership_key, created_at)
       values ('forged-member', $1, $2, $3, 'forged-key', now())`,
      [org.tokenId, groupId, bo],
    );
    // Any sync of the group: its records don't add up, so its team keeps nobody until an operator repairs them.
    expect((await org.client.renameGroup(groupId, "Platform")).status).toBeLessThan(500);
    expect(await team(groupId)).not.toContain(org.mail("bo"));
    await reconcileOrg(org.orgId, { apply: true });
    expect(await team(groupId)).toEqual([]);

    // The operator removes what doesn't verify, and the next sync brings the team back as the directory has it.
    const verify = await trust(["trust", "verify", `scim-group:${groupId}`]);
    expect(verify.code, verify.output).not.toBe(0);
    const repaired = await trust(["trust", "repair", `scim-group:${groupId}`, "--by", "tester", "--remove", "--yes"]);
    expect(repaired.code, repaired.output).toBe(0);
    await reconcileOrg(org.orgId, { apply: true });
    expect(await team(groupId)).toEqual([org.mail("ana")]);
  });

  it("doesn't put back a removed group member with an old copy of their record", async () => {
    const org = await scimOrg(harness);
    const ana = await person(org, "ana");
    const bo = await person(org, "bo");
    const group = await org.client.createGroup("Finance", [ana, bo]);
    const groupId = String(group.body.id);
    expect(await team(groupId)).toEqual([org.mail("ana"), org.mail("bo")]);
    // The genuine record, seal and all, as a backup holds it.
    const [copy] = await database().query<Record<string, unknown>>(
      "select * from core_platform.scim_group_members where group_id = $1 and scim_user_id = $2",
      [groupId, bo],
    );
    expect((await org.client.removeMember(groupId, bo)).status).toBeLessThan(300);
    expect(await team(groupId)).toEqual([org.mail("ana")]);

    await withSql(
      `insert into core_platform.scim_group_members (id, connection_id, group_id, scim_user_id, membership_key,
         created_at, seal) values ($1, $2, $3, $4, $5, $6, $7)`,
      [
        copy?.id,
        copy?.connection_id,
        copy?.group_id,
        copy?.scim_user_id,
        copy?.membership_key,
        copy?.created_at,
        copy?.seal,
      ],
    );
    await reconcileOrg(org.orgId, { apply: true });
    expect(await team(groupId)).not.toContain(org.mail("bo"));
  });

  it("links nobody through a deleted user's record pointed at someone else with SQL", async () => {
    const org = await scimOrg(harness);
    const other = await scimOrg(harness);
    await person(other, "victim");
    const [victim] = await database().query<{ id: string }>("select id from core_platform.users where email = $1", [
      other.mail("victim"),
    ]);
    const leaver = await org.client.createUser(org.mail("leaver"), { externalId: "leaver-1" });
    expect((await org.client.deleteUser(String(leaver.body.id))).status).toBe(204);
    // What the plugin keeps of a deleted user, to link them again if the directory sends them back.
    await withSql("update core_platform.scim_identity_tombstones set user_id = $1 where external_id = 'leaver-1'", [
      victim?.id,
    ]);
    const back = await org.client.createUser(org.mail("leaver"), { externalId: "leaver-1" });
    expect(back.status).toBeGreaterThanOrEqual(400);
    expect(await member(org.orgId, other.mail("victim"))).toBeUndefined();
    const [email] = await database().query<{ email: string }>("select email from core_platform.users where id = $1", [
      victim?.id,
    ]);
    expect(email?.email).toBe(other.mail("victim"));
  });
});
