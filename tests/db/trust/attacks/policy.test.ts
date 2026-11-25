/** Policies changed with SQL: the org stops granting anything rather than evaluating them. */
import { describe, expect, it } from "vitest";

import { asUser, builtInRole, createTestAuthz, project, worlds } from "../../authz/helpers.ts";
import { migratedDatabase } from "../../helpers.ts";
import { forgetRecentTamper, restart, tamperAlerts } from "./support.ts";

describe("attack: policies written with SQL", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);

  it("a built-in policy edited in place locks every org, so it allows nothing", async () => {
    forgetRecentTamper();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(true);
    // Widen the viewer's own policy to everything.
    await database().tamper(
      `update core_platform.policies set cedar_text = 'permit (principal, action, resource);'
        where org_id is null and system_key is null and permission_set_version_id is not null`,
      [],
      { triggersOff: true },
    );
    // Until the policies are read again, the verified copy still applies: nothing widened.
    expect(await asUser(authz, user, org.id).check("demo:project:delete", project("p1", appA.id))).toBe(false);
    restart(database());
    const { authz: later } = createTestAuthz(database());
    expect(await asUser(later, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    expect(await asUser(later, user, org.id).check("demo:project:delete", project("p1", appA.id))).toBe(false);
    expect(await tamperAlerts(database(), { table: "policies" })).not.toEqual([]);
  });

  it("an org's policy copied from another org doesn't verify there", async () => {
    forgetRecentTamper();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const first = await world();
    const second = await world();
    await assign({ org: second.org.id, role: builtInRole("demo:viewer"), user: second.user.id });
    // Point one of the first org's rows at the second org, keeping its seal.
    await database().tamper(
      `insert into core_platform.role_assignments (id, org_id, role_id, principal_type, user_id, seal)
       select gen_random_uuid(), $1, role_id, principal_type, user_id, seal
         from core_platform.role_assignments where org_id = $2 limit 1`,
      [first.org.id, second.org.id],
      { triggersOff: true },
    );
    restart(database());
    expect(
      await asUser(authz, second.user, first.org.id).check("demo:project:read", project("p1", first.appA.id)),
    ).toBe(false);
    expect(await tamperAlerts(database(), { orgId: String(first.org.id) })).not.toEqual([]);
  });
});
