/**
 * Extensions in both modes (feature 013, task T028, FR-020): the test extension's Admin page and route work in a
 * single-org and a multi-org installation, its route acts in the org a request names with `x-core-platform-org`, and a
 * request that names none acts in the person's last-used org.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { testExtension } from "../../extensions/test-extension.ts";
import { builtInRole, worlds } from "../authz/helpers.ts";
import { createTestConsole, resolveAs, signedIn, type TestConsole, testModules } from "../console/helpers.ts";
import { migratedDatabase } from "../helpers.ts";

const DAY = 86_400_000;
const ROUTE = "/api/core-platform/v1/testext/settings";

/** Each mode in a database of its own: a single-org installation has exactly one org. */
describe.each(["single", "multi"] as const)("the test extension in a %s-org installation", (mode) => {
  const database = migratedDatabase();
  const { make, assign } = worlds(database);
  let setup: TestConsole;

  beforeAll(async () => {
    setup = createTestConsole(database(), testModules(), { extensions: [testExtension], orgMode: mode });
    await setup.cp.authz.syncBuiltIns();
  });

  const licensed = (orgId: unknown) =>
    setup.cp.licensing.grant({ orgId: String(orgId), moduleId: "test-enterprise", endsAt: new Date(Date.now() + DAY) });
  const changedIn = async (orgId: unknown) =>
    (
      await database().query(
        "select 1 from core_platform.audit_log where action = 'platform:testext:settings-changed' and org_id = $1",
        [orgId],
      )
    ).length;

  it("serves its Admin page and its route", async () => {
    const org = await make.org();
    await licensed(org.id);
    const admin = await signedIn(setup, [org.id]);
    await assign({ org: org.id, role: builtInRole("platform:security-admin"), user: admin.userId });
    const base = mode === "single" ? "" : `/${org.slug}`;
    expect(await resolveAs(setup, admin.person, `${base}/admin/security/test-settings`)).toMatchObject({
      outcome: "allowed",
    });
    expect((await admin.person.request(ROUTE, { method: "PUT", json: {} })).status).toBe(200);
    expect(await changedIn(org.id)).toBe(1);
  });

  if (mode === "multi") {
    it("acts in the org the request names, else in the last-used org", async () => {
      const first = await make.org();
      const second = await make.org();
      for (const org of [first, second]) await licensed(org.id);
      const admin = await signedIn(setup, [first.id, second.id]);
      for (const org of [first, second]) {
        await assign({ org: org.id, role: builtInRole("platform:security-admin"), user: admin.userId });
      }
      // signedIn made the first org the last used; the request names the second, as its page would.
      const named = await admin.person.request(ROUTE, {
        method: "PUT",
        json: {},
        headers: { "x-core-platform-org": String(second.id) },
      });
      expect(named.status).toBe(200);
      expect([await changedIn(first.id), await changedIn(second.id)]).toEqual([0, 1]);
      expect((await admin.person.request(ROUTE, { method: "PUT", json: {} })).status).toBe(200);
      expect([await changedIn(first.id), await changedIn(second.id)]).toEqual([1, 1]);
    });
  }
});
