/** Billing grants and sign-in requirements written with SQL. */
import { describe, expect, it } from "vitest";

import { newId } from "../../../../src/db/ids.ts";
import { demoModule, paidModule } from "../../../auth-app/lib/demo-module.ts";
import { asUser, builtInRole, createTestAuthz, project, worlds } from "../../authz/helpers.ts";
import { migratedDatabase } from "../../helpers.ts";
import { forgetRecentTamper, restart, tamperAlerts } from "./support.ts";

describe("attack: grants and requirements written with SQL", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);

  it("a billing grant inserted with SQL turns on nothing", async () => {
    forgetRecentTamper();
    const { authz } = createTestAuthz(database(), { modules: [demoModule, paidModule] });
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    await database().tamper("insert into core_platform.entitlements (id, org_id, module_id) values ($1, $2, $3)", [
      newId(),
      org.id,
      paidModule.id,
    ]);
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    expect(await tamperAlerts(database(), { orgId: String(org.id), check: "digest" })).not.toEqual([]);
  });

  it("a sign-in requirement changed with SQL locks the org rather than being dropped", async () => {
    forgetRecentTamper();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    await database().query(
      "insert into core_platform.sign_in_requirements (id, org_id, domain, provider) values ($1, $2, 'example.org', 'sso')",
      [newId(), org.id],
    );
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(true);
    await database().tamper(
      "update core_platform.sign_in_requirements set domain = 'elsewhere.example' where org_id = $1",
      [org.id],
    );
    restart(database());
    const { authz: later } = createTestAuthz(database());
    expect(await asUser(later, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    expect(await tamperAlerts(database(), { orgId: String(org.id), table: "sign_in_requirements" })).not.toEqual([]);
  });
});
