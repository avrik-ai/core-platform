/** US4: role assignments name exactly one principal and a role that fits the org and scope (FR-005). */
import { describe, expect, it } from "vitest";

import { factories, outcome, PG } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";

describe("role assignments", () => {
  const database = migratedDatabase();
  const make = factories(database);

  async function setup() {
    const { org, user } = await make.member();
    return {
      org,
      user,
      team: await make.team(org.id),
      serviceAccount: await make.serviceAccount(org.id),
      app: await make.app(org.id),
      orgRole: await make.role(org.id, { scope: "org" }),
      appRole: await make.role(org.id, { scope: "app" }),
    };
  }

  it("need exactly one principal, matching principal_type", async () => {
    const { org, user, team, orgRole } = await setup();
    const base = { org_id: org.id, role_id: orgRole.id };
    expect(await outcome(make.roleAssignment({ ...base, principal_type: "user" }))).toBe(PG.checkViolation);
    expect(
      await outcome(make.roleAssignment({ ...base, principal_type: "user", user_id: user.id, team_id: team.id })),
    ).toBe(PG.checkViolation);
    expect(await outcome(make.roleAssignment({ ...base, principal_type: "team", user_id: user.id }))).toBe(
      PG.checkViolation,
    );
  });

  it("accept a user, a team or a service account", async () => {
    const { org, user, team, serviceAccount, orgRole } = await setup();
    const base = { org_id: org.id, role_id: orgRole.id };
    expect(await outcome(make.roleAssignment({ ...base, principal_type: "user", user_id: user.id }))).toBe("ok");
    expect(await outcome(make.roleAssignment({ ...base, principal_type: "team", team_id: team.id }))).toBe("ok");
    expect(
      await outcome(
        make.roleAssignment({ ...base, principal_type: "service_account", service_account_id: serviceAccount.id }),
      ),
    ).toBe("ok");
  });

  it("can't use another org's role, but can use a built-in one", async () => {
    const { org, user } = await setup();
    const otherOrg = await make.org();
    const theirRole = await make.role(otherOrg.id);
    const builtIn = await make.role(null);
    const base = { org_id: org.id, principal_type: "user", user_id: user.id };
    expect(await outcome(make.roleAssignment({ ...base, role_id: theirRole.id }))).toBe(PG.checkViolation);
    expect(await outcome(make.roleAssignment({ ...base, role_id: builtIn.id }))).toBe("ok");
  });

  it("can't assign an org-scoped role to one App", async () => {
    const { org, user, app, orgRole } = await setup();
    expect(
      await outcome(
        make.roleAssignment({
          org_id: org.id,
          role_id: orgRole.id,
          principal_type: "user",
          user_id: user.id,
          app_id: app.id,
        }),
      ),
    ).toBe(PG.checkViolation);
  });

  it("can assign an App-scoped role for the whole org or for one App", async () => {
    const { org, user, app, appRole } = await setup();
    const base = { org_id: org.id, role_id: appRole.id, principal_type: "user", user_id: user.id };
    expect(await outcome(make.roleAssignment(base))).toBe("ok");
    expect(await outcome(make.roleAssignment({ ...base, app_id: app.id }))).toBe("ok");
  });

  it("are checked again when updated", async () => {
    const { org, user, app, orgRole, appRole } = await setup();
    const assignment = await make.roleAssignment({
      org_id: org.id,
      role_id: appRole.id,
      principal_type: "user",
      user_id: user.id,
      app_id: app.id,
    });
    expect(
      await outcome(
        database().query("update core_platform.role_assignments set role_id = $1 where id = $2", [
          orgRole.id,
          assignment.id,
        ]),
      ),
    ).toBe(PG.checkViolation);
  });
});

describe("roles", () => {
  const database = migratedDatabase();
  const make = factories(database);

  it("can't change org or scope after creation, because assignments were checked against them", async () => {
    const org = await make.org();
    const role = await make.role(org.id, { scope: "app" });
    expect(
      await outcome(database().query("update core_platform.roles set scope = 'org' where id = $1", [role.id])),
    ).toBe(PG.checkViolation);
    expect(
      await outcome(database().query("update core_platform.roles set org_id = null where id = $1", [role.id])),
    ).toBe(PG.checkViolation);
    expect(
      await outcome(database().query("update core_platform.roles set name = 'Renamed' where id = $1", [role.id])),
    ).toBe("ok");
  });
});
