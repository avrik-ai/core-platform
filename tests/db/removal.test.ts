/** US4: removal marks records instead of deleting them, and removes access (FR-011, FR-011a, FR-011c). */
import { describe, expect, it } from "vitest";

import { newId } from "../../src/db/ids.ts";
import { factories, outcome, PG } from "./factories.ts";
import { migratedDatabase } from "./helpers.ts";
import { migrateSampleProducts } from "./products.ts";

describe("removal", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const remove = (table: string, id: unknown) =>
    database().query(`update core_platform.${table} set removed_at = now() where id = $1`, [id]);
  const restore = (table: string, id: unknown) =>
    database().query(`update core_platform.${table} set removed_at = null where id = $1`, [id]);
  const count = async (sql: string, values: unknown[]) =>
    (await database().query<{ count: number }>(`select count(*)::int as count from ${sql}`, values))[0]?.count;

  /** A user with every kind of access in one org. */
  async function populatedOrg() {
    const { org, user } = await make.member();
    const team = await make.team(org.id);
    await make.teamMember(team.id, org.id, user.id);
    const app = await make.app(org.id);
    const serviceAccount = await make.serviceAccount(org.id);
    const role = await make.role(org.id, { scope: "app" });
    await make.roleAssignment({ org_id: org.id, role_id: role.id, principal_type: "user", user_id: user.id });
    await make.roleAssignment({ org_id: org.id, role_id: role.id, principal_type: "team", team_id: team.id });
    await make.roleAssignment({
      org_id: org.id,
      role_id: role.id,
      principal_type: "service_account",
      service_account_id: serviceAccount.id,
    });
    const key = await make.apiKey(org.id, serviceAccount.id, { app_id: app.id });
    return { org, user, team, app, serviceAccount, role, key };
  }

  it("rejects deleting a referenced org, App, team, user or service account outright, including from a product's rows (FR-011)", async () => {
    await migrateSampleProducts(database());
    const { org, user, team, app, serviceAccount } = await populatedOrg();
    await database().query("insert into insights.data_sources (id, app_id, name) values ($1, $2, 'Warehouse')", [
      newId(),
      app.id,
    ]);
    for (const [table, id] of [
      ["orgs", org.id],
      ["apps", app.id],
      ["teams", team.id],
      ["users", user.id],
      ["service_accounts", serviceAccount.id],
    ] as const) {
      expect(
        await outcome(database().query(`delete from core_platform.${table} where id = $1`, [id])),
        `delete from ${table}`,
      ).toBe(PG.foreignKeyViolation);
    }
    // The product row's reference is what blocks deleting the App.
    await database().query("delete from core_platform.api_keys where app_id = $1", [app.id]);
    expect(await outcome(database().query("delete from core_platform.apps where id = $1", [app.id]))).toBe(
      PG.foreignKeyViolation,
    );
  });

  it("of a user deletes their memberships and role assignments, and restoring doesn't bring them back (FR-011a)", async () => {
    const { user } = await populatedOrg();
    await remove("users", user.id);
    expect(await count("core_platform.org_members where user_id = $1", [user.id])).toBe(0);
    expect(await count("core_platform.team_members where user_id = $1", [user.id])).toBe(0);
    expect(await count("core_platform.role_assignments where user_id = $1", [user.id])).toBe(0);

    await restore("users", user.id);
    expect(await count("core_platform.org_members where user_id = $1", [user.id])).toBe(0);
    expect(await count("core_platform.role_assignments where user_id = $1", [user.id])).toBe(0);
  });

  it("of a service account deletes its role assignments and revokes its API keys (FR-011a)", async () => {
    const { serviceAccount, key } = await populatedOrg();
    await remove("service_accounts", serviceAccount.id);
    expect(await count("core_platform.role_assignments where service_account_id = $1", [serviceAccount.id])).toBe(0);
    const [revoked] = await database().query<{ revoked_at: Date | null }>(
      "select revoked_at from core_platform.api_keys where id = $1",
      [key.id],
    );
    expect(revoked?.revoked_at).toBeInstanceOf(Date);

    await restore("service_accounts", serviceAccount.id);
    const [still] = await database().query<{ revoked_at: Date | null }>(
      "select revoked_at from core_platform.api_keys where id = $1",
      [key.id],
    );
    expect(still?.revoked_at).toBeInstanceOf(Date);
  });

  it("of an org or App leaves everything inside it as it was", async () => {
    const { org, app, team, user } = await populatedOrg();
    const snapshot = () =>
      database().query(
        `select (select count(*) from core_platform.org_members where org_id = $1) as members,
                (select count(*) from core_platform.team_members where org_id = $1) as team_members,
                (select count(*) from core_platform.role_assignments where org_id = $1) as assignments,
                (select count(*) from core_platform.api_keys where org_id = $1 and revoked_at is null) as keys`,
        [org.id],
      );
    const before = await snapshot();
    await remove("apps", app.id);
    await remove("orgs", org.id);
    expect(await snapshot()).toEqual(before);
    await restore("orgs", org.id);
    await restore("apps", app.id);
    expect(await snapshot()).toEqual(before);
    expect(team.id).toBeDefined();
    expect(user.id).toBeDefined();
  });

  it("blocks new access to a removed record until it's restored (FR-011c)", async () => {
    const { org, team, app, serviceAccount, role } = await populatedOrg();
    const newcomer = await make.user();

    await remove("orgs", org.id);
    expect(await outcome(make.orgMember(org.id, newcomer.id)), "membership in a removed org").toBe(
      PG.foreignKeyViolation,
    );
    await restore("orgs", org.id);
    await make.orgMember(org.id, newcomer.id);

    await remove("teams", team.id);
    expect(await outcome(make.teamMember(team.id, org.id, newcomer.id)), "joining a removed team").toBe(
      PG.foreignKeyViolation,
    );
    expect(
      await outcome(
        make.roleAssignment({ org_id: org.id, role_id: role.id, principal_type: "team", team_id: team.id }),
      ),
      "a role for a removed team",
    ).toBe(PG.foreignKeyViolation);
    await restore("teams", team.id);

    await remove("apps", app.id);
    expect(
      await outcome(
        make.roleAssignment({
          org_id: org.id,
          role_id: role.id,
          principal_type: "user",
          user_id: newcomer.id,
          app_id: app.id,
        }),
      ),
      "a role in a removed App",
    ).toBe(PG.foreignKeyViolation);
    expect(await outcome(make.apiKey(org.id, serviceAccount.id, { app_id: app.id })), "a key for a removed App").toBe(
      PG.foreignKeyViolation,
    );
    await restore("apps", app.id);

    await remove("service_accounts", serviceAccount.id);
    expect(await outcome(make.apiKey(org.id, serviceAccount.id)), "a key for a removed service account").toBe(
      PG.foreignKeyViolation,
    );
    expect(
      await outcome(
        make.roleAssignment({
          org_id: org.id,
          role_id: role.id,
          principal_type: "service_account",
          service_account_id: serviceAccount.id,
        }),
      ),
      "a role for a removed service account",
    ).toBe(PG.foreignKeyViolation);
    await restore("service_accounts", serviceAccount.id);
    expect(await outcome(make.apiKey(org.id, serviceAccount.id))).toBe("ok");

    const leaving = await make.user();
    await remove("users", leaving.id);
    expect(await outcome(make.orgMember(org.id, leaving.id)), "membership for a removed user").toBe(
      PG.foreignKeyViolation,
    );
  });
});
