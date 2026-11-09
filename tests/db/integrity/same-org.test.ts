/** US4: records of one org can't be linked to another org's (FR-006, FR-009, FR-010). */
import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { factories, outcome, PG } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";

describe("links between orgs", () => {
  const database = migratedDatabase();
  const make = factories(database);

  async function twoOrgs() {
    const ours = await make.member();
    const theirs = await make.member();
    return {
      ours,
      theirs,
      theirApp: await make.app(theirs.org.id),
      theirTeam: await make.team(theirs.org.id),
      theirServiceAccount: await make.serviceAccount(theirs.org.id),
    };
  }

  it("a team membership can't join another org's team (FR-006)", async () => {
    const { ours, theirTeam } = await twoOrgs();
    expect(await outcome(make.teamMember(theirTeam.id, ours.org.id, ours.user.id))).toBe(PG.foreignKeyViolation);
  });

  it("a cloud account can't belong to another org's App", async () => {
    const { ours, theirApp } = await twoOrgs();
    expect(await outcome(make.cloudAccount(ours.org.id, { app_id: theirApp.id }))).toBe(PG.foreignKeyViolation);
  });

  it("a role assignment can't name another org's team, service account or App", async () => {
    const { ours, theirApp, theirTeam, theirServiceAccount } = await twoOrgs();
    const role = await make.role(ours.org.id, { scope: "app" });
    const base = { org_id: ours.org.id, role_id: role.id };
    expect(await outcome(make.roleAssignment({ ...base, principal_type: "team", team_id: theirTeam.id }))).toBe(
      PG.foreignKeyViolation,
    );
    expect(
      await outcome(
        make.roleAssignment({ ...base, principal_type: "service_account", service_account_id: theirServiceAccount.id }),
      ),
    ).toBe(PG.foreignKeyViolation);
    expect(
      await outcome(
        make.roleAssignment({ ...base, principal_type: "user", user_id: ours.user.id, app_id: theirApp.id }),
      ),
    ).toBe(PG.foreignKeyViolation);
  });

  it("a role assignment can't name a user who isn't a member of the org", async () => {
    const { ours, theirs } = await twoOrgs();
    const role = await make.role(ours.org.id);
    expect(
      await outcome(
        make.roleAssignment({ org_id: ours.org.id, role_id: role.id, principal_type: "user", user_id: theirs.user.id }),
      ),
    ).toBe(PG.foreignKeyViolation);
  });

  it("an API key can't belong to another org's service account or App", async () => {
    const { ours, theirApp, theirServiceAccount } = await twoOrgs();
    const ourServiceAccount = await make.serviceAccount(ours.org.id);
    expect(await outcome(make.apiKey(ours.org.id, theirServiceAccount.id))).toBe(PG.foreignKeyViolation);
    expect(await outcome(make.apiKey(ours.org.id, ourServiceAccount.id, { app_id: theirApp.id }))).toBe(
      PG.foreignKeyViolation,
    );
  });

  it("a role can't use another org's policy as its template, but can use a built-in one", async () => {
    const { ours, theirs } = await twoOrgs();
    const theirPolicy = await make.policy(theirs.org.id, { kind: "template" });
    const builtInPolicy = await make.policy(null, { kind: "template" });
    const ourPolicy = await make.policy(ours.org.id, { kind: "template" });

    expect(await outcome(make.role(ours.org.id, { template_id: theirPolicy.id }))).toBe(PG.checkViolation);
    expect(await outcome(make.role(null, { template_id: ourPolicy.id }))).toBe(PG.checkViolation);
    expect(await outcome(make.role(ours.org.id, { template_id: builtInPolicy.id }))).toBe("ok");
    expect(await outcome(make.role(ours.org.id, { template_id: ourPolicy.id }))).toBe("ok");

    const role = await make.role(ours.org.id);
    expect(
      await outcome(
        database().query("update core_platform.roles set template_id = $1 where id = $2", [theirPolicy.id, role.id]),
      ),
    ).toBe(PG.checkViolation);
  });
});

describe("org membership", () => {
  const database = migratedDatabase();
  const make = factories(database);

  it("is required for a team membership (FR-009)", async () => {
    const org = await make.org();
    const team = await make.team(org.id);
    const outsider = await make.user();
    expect(await outcome(make.teamMember(team.id, org.id, outsider.id))).toBe(PG.foreignKeyViolation);
  });

  it("takes the user's team memberships and role assignments in that org with it, and nothing elsewhere (FR-010)", async () => {
    const user = await make.user();
    const [org, other] = [await make.org(), await make.org()];
    for (const each of [org, other]) {
      await make.orgMember(each.id, user.id);
      const team = await make.team(each.id);
      await make.teamMember(team.id, each.id, user.id);
      const role = await make.role(each.id);
      await make.roleAssignment({ org_id: each.id, role_id: role.id, principal_type: "user", user_id: user.id });
    }

    await database().query("delete from core_platform.org_members where org_id = $1 and user_id = $2", [
      org.id,
      user.id,
    ]);

    const count = async (table: string, orgId: unknown) =>
      (
        await database().query<{ count: number }>(
          `select count(*)::int as count from core_platform.${table} where org_id = $1 and user_id = $2`,
          [orgId, user.id],
        )
      )[0]?.count;
    expect(await count("team_members", org.id)).toBe(0);
    expect(await count("role_assignments", org.id)).toBe(0);
    expect(await count("team_members", other.id)).toBe(1);
    expect(await count("role_assignments", other.id)).toBe(1);
  });

  it("can't be added for an org or user that doesn't exist", async () => {
    const org = await make.org();
    expect(await outcome(make.orgMember(org.id, newId()))).toBe(PG.foreignKeyViolation);
    expect(await outcome(make.orgMember(newId(), (await make.user()).id))).toBe(PG.foreignKeyViolation);
  });
});
