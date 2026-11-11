/**
 * Admin items whose platform action can be granted per App (feature 008, task T008, research R2): App Admins see and
 * open them for their Apps, through one batch decision; members without them see neither.
 */
import { beforeAll, describe, expect, it } from "vitest";

import type { CorePlatformDatabase } from "../../../src/db/migrate.ts";
import { simulatedAwsProvider } from "../../../src/server/cloud/providers/simulated.ts";
import { createConsole } from "../../../src/server/console/create-console.ts";
import { defineBrand } from "../../../src/ui/brand/define-brand.ts";
import { load } from "../../unit/console/helpers.ts";
import { BASE_URL, memoryMailer, TEST_SECRET } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, resolveAs, signedIn, type TestConsole, testModules, worlds } from "./helpers.ts";

describe("Admin items allowed per App", () => {
  const database = migratedDatabase();
  const { make, assign } = worlds(database);
  let setup: TestConsole;

  beforeAll(async () => {
    const mail = memoryMailer();
    const cp = createConsole({
      brand: defineBrand({ name: "Test Console" }),
      landing: load,
      modules: testModules(),
      database: database().db as unknown as CorePlatformDatabase,
      auth: { baseURL: BASE_URL, secret: TEST_SECRET, mailer: mail, selfSignUp: true },
      cloud: { providers: [simulatedAwsProvider()] },
    });
    setup = { cp, mail, database: database() };
    await cp.authz.syncBuiltIns();
  });

  async function world() {
    const org = await make.org({ slug: `org-${Math.random().toString(36).slice(2, 9)}` });
    const sales = await make.app(org.id, { name: "Sales", slug: "sales", enabled_modules: JSON.stringify(["notes"]) });
    return { org, sales, slug: String(org.slug) };
  }

  const adminHrefs = (result: Awaited<ReturnType<typeof resolveAs>>) => {
    if (result.outcome !== "allowed") throw new Error(result.outcome);
    return result.shell.admin.flatMap((group) => group.items.map((item) => item.href));
  };

  it("lists and serves Cloud accounts to an App Admin of one App", async () => {
    const { org, sales, slug } = await world();
    const appAdmin = await signedIn(setup, [org.id]);
    await assign({ org: org.id, role: builtInRole("platform:app-admin"), user: appAdmin.userId, app: sales.id });
    const hrefs = adminHrefs(await resolveAs(setup, appAdmin.person, `/${slug}/sales/home`));
    expect(hrefs).toContain(`/${slug}/admin/cloud/accounts`);
    expect(hrefs).not.toContain(`/${slug}/admin/org/users`);
    expect(await resolveAs(setup, appAdmin.person, `/${slug}/admin/cloud/accounts`)).toMatchObject({
      outcome: "allowed",
    });
  });

  it("lists and serves Service accounts and the Audit log to an App Admin of one App (FR-038, FR-039)", async () => {
    const { org, sales, slug } = await world();
    const appAdmin = await signedIn(setup, [org.id]);
    await assign({ org: org.id, role: builtInRole("platform:app-admin"), user: appAdmin.userId, app: sales.id });
    const hrefs = adminHrefs(await resolveAs(setup, appAdmin.person, `/${slug}/sales/home`));
    expect(hrefs).toContain(`/${slug}/admin/org/service-accounts`);
    expect(hrefs).toContain(`/${slug}/admin/security/audit`);
    expect(hrefs).not.toContain(`/${slug}/admin/org/teams`);
    expect(await resolveAs(setup, appAdmin.person, `/${slug}/admin/org/service-accounts`)).toMatchObject({
      outcome: "allowed",
    });
    expect(await resolveAs(setup, appAdmin.person, `/${slug}/admin/security/audit`)).toMatchObject({
      outcome: "allowed",
    });
  });

  it("neither lists nor serves them to a member without them", async () => {
    const { org, sales, slug } = await world();
    const viewer = await signedIn(setup, [org.id]);
    await assign({ org: org.id, role: builtInRole("notes:viewer"), user: viewer.userId, app: sales.id });
    expect(adminHrefs(await resolveAs(setup, viewer.person, `/${slug}/sales/home`))).toEqual([]);
    expect(await resolveAs(setup, viewer.person, `/${slug}/admin/cloud/accounts`)).toMatchObject({
      outcome: "not-found",
    });
    expect(await resolveAs(setup, viewer.person, `/${slug}/admin/org/service-accounts`)).toMatchObject({
      outcome: "not-found",
    });
    expect(await resolveAs(setup, viewer.person, `/${slug}/admin/security/audit`)).toMatchObject({
      outcome: "not-found",
    });
  });
});
