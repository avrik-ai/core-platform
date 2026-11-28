/**
 * The provisioning API (feature 012, US4, task T047, FR-016 to FR-018, research R6): members and teams are created
 * with no roles and marked managed; ending a member ends their sessions in the org and their seats; teams keep exactly
 * the members given; releasing a connection clears its marks; an email in a domain another org requires is refused;
 * every change is audited with the connection as source; and a connection must belong to the extension.
 */
import { describe, expect, it } from "vitest";

import { createProvisioningApi } from "../../../src/server/directory/provisioning.ts";
import { testExtension } from "../../extensions/test-extension.ts";
import { builtInRole, createTestAuthz, worlds } from "../authz/helpers.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";

const CONNECTION = "testext:conn-7";

describe("the provisioning API", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const api = () => createProvisioningApi(database().db as never, testExtension);

  it("adds and ends members, with no roles, marked managed, audited with the connection", async () => {
    const org = await make.org();
    const user = await make.user();
    await api().addMember(String(org.id), String(user.id), CONNECTION);
    const [member] = await database().query(
      "select status, managed_by from core_platform.org_members where org_id = $1 and user_id = $2",
      [org.id, user.id],
    );
    expect(member).toEqual({ status: "active", managed_by: CONNECTION });
    expect(
      await database().query("select 1 from core_platform.role_assignments where user_id = $1", [user.id]),
    ).toEqual([]);
    await database().query(
      "insert into core_platform.sessions (id, user_id, token, expires_at, active_org_id) values (gen_random_uuid(), $1, $2, now() + interval '1 day', $3)",
      [user.id, `token-${user.id}`, org.id],
    );
    await api().endMember(String(org.id), String(user.id), CONNECTION);
    expect(
      await database().query("select 1 from core_platform.org_members where org_id = $1 and user_id = $2", [
        org.id,
        user.id,
      ]),
    ).toEqual([]);
    const [session] = await database().query("select active_org_id from core_platform.sessions where user_id = $1", [
      user.id,
    ]);
    expect(session).toEqual({ active_org_id: null });
    const audit = await database().query(
      "select action, source, actor_type from core_platform.audit_log where org_id = $1 and source = $2 order by at",
      [org.id, CONNECTION],
    );
    expect(audit).toEqual([
      { action: "platform:provisioning:member-added", source: CONNECTION, actor_type: "system" },
      { action: "platform:provisioning:member-ended", source: CONNECTION, actor_type: "system" },
    ]);
  });

  // The console refuses removing the last Org Owner; a provisioning connection is refused too.
  it("refuses ending the membership of the org's last Org Owner", async () => {
    const org = await make.org();
    const owner = await make.user();
    await make.orgMember(org.id, owner.id);
    await createTestAuthz(database()).authz.syncBuiltIns();
    const assignOwner = (userId: unknown) =>
      worlds(database).assign({ org: org.id, role: builtInRole("platform:org-owner"), user: userId });
    await assignOwner(owner.id);
    await expect(api().endMember(String(org.id), String(owner.id), CONNECTION)).rejects.toThrow(/last Org Owner/);
    expect(
      await database().query("select 1 from core_platform.org_members where org_id = $1 and user_id = $2", [
        org.id,
        owner.id,
      ]),
    ).toHaveLength(1);
    // With a second active owner, the first can go.
    const second = await make.user();
    await make.orgMember(org.id, second.id);
    await assignOwner(second.id);
    await api().endMember(String(org.id), String(owner.id), CONNECTION);
    await expect(api().endMember(String(org.id), String(second.id), CONNECTION)).rejects.toThrow(/last Org Owner/);
  });

  it("keeps a team's members as given, removes it, and releases the connection's marks", async () => {
    const org = await make.org();
    const [one, two] = [await make.user(), await make.user()];
    for (const user of [one, two]) await api().addMember(String(org.id), String(user.id), CONNECTION);
    const { teamId } = await api().upsertTeam(String(org.id), CONNECTION, {
      name: "Engineers",
      memberIds: [String(one.id), String(two.id)],
    });
    await api().upsertTeam(String(org.id), CONNECTION, { teamId, name: "Engineers", memberIds: [String(one.id)] });
    const members = await database().query("select user_id from core_platform.team_members where team_id = $1", [
      teamId,
    ]);
    expect(members).toEqual([{ user_id: one.id }]);
    const [team] = await database().query("select managed_by from core_platform.teams where id = $1", [teamId]);
    expect(team).toEqual({ managed_by: CONNECTION });

    await api().release(String(org.id), CONNECTION);
    expect(
      await database().query("select 1 from core_platform.org_members where org_id = $1 and managed_by is not null", [
        org.id,
      ]),
    ).toEqual([]);
    await api().upsertTeam(String(org.id), CONNECTION, { teamId, name: "Engineers", memberIds: [] });
    await api().removeTeam(String(org.id), CONNECTION, teamId);
    const [removed] = await database().query(
      "select removed_at is not null as removed from core_platform.teams where id = $1",
      [teamId],
    );
    expect(removed).toEqual({ removed: true });
  });

  it("refuses an email another org requires, and connections or audit actions that aren't the extension's", async () => {
    const [org, other] = [await make.org(), await make.org()];
    const domain = `prov-${Date.now()}.test`;
    const user = await make.user({ email: `ana@${domain}` });
    await database().query(
      "insert into core_platform.sign_in_requirements (id, org_id, domain, provider) values (gen_random_uuid(), $1, $2, 'sso')",
      [other.id, domain],
    );
    await expect(api().addMember(String(org.id), String(user.id), CONNECTION)).rejects.toThrow(/another org requires/);
    await expect(api().addMember(String(org.id), String(user.id), "other:conn")).rejects.toThrow(/testext:/);
    const free = await make.user();
    await expect(
      api().addMember(String(org.id), String(free.id), CONNECTION, { action: "platform:sso:provider-added" }),
    ).rejects.toThrow(/isn't one the extension declares/);
  });
});
