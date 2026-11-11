/**
 * Reserved slugs (feature 007, task T013, research R4): with the directory's `reservedSlugs` option, which
 * createConsole sets, org and App addresses can't shadow the console's own paths. Without it, nothing changes.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import { createApp, updateApp } from "../../../src/server/directory/apps.ts";
import { createOrg, getOrgSettings, updateOrgSettings } from "../../../src/server/directory/orgs.ts";
import {
  accessFor,
  builtInRole,
  createTestDirectory,
  sessionFor,
  type TestDirectory,
  worlds,
} from "../directory/helpers.ts";
import { migratedDatabase } from "../helpers.ts";

const reservedSlugs = { org: ["sign-in", "api", "brand"], app: ["settings", "admin", "deletion"] };

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CorePlatformAdminError) return error;
    throw error;
  }
  throw new Error("Expected a refusal");
}

describe("reserved org and App slugs", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let console: TestDirectory;
  let plain: TestDirectory;

  beforeAll(async () => {
    console = createTestDirectory(database(), { reservedSlugs, orgs: { allowCreation: true } });
    plain = createTestDirectory(database(), { orgs: { allowCreation: true } });
    await console.authz.syncBuiltIns();
  });

  async function owner(setup: TestDirectory) {
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    return accessFor(setup, user, org.id);
  }

  it("refuses a reserved org slug when creating or renaming an org, with a message on the slug", async () => {
    const person = await make.user({ email_verified: true });
    const created = await refusal(createOrg(sessionFor(person), console.directory, { name: "Api", slug: "api" }));
    expect(created.code).toBe("invalid");
    expect(created.detail?.fields).toEqual([
      { path: "slug", message: expect.stringMatching(/api.*reserved|reserved/i) },
    ]);

    const access = await owner(console);
    const { base } = await getOrgSettings(access);
    const renamed = await refusal(updateOrgSettings(access, { slug: "sign-in", base }));
    expect(renamed.code).toBe("invalid");
    expect(renamed.detail?.fields?.[0]?.path).toBe("slug");
  });

  it("refuses a reserved App slug when creating or renaming an App", async () => {
    const access = await owner(console);
    for (const slug of reservedSlugs.app) {
      const error = await refusal(createApp(access, { name: "Reserved", slug }));
      expect(error.code).toBe("invalid");
      expect(error.detail?.fields?.[0]?.path).toBe("slug");
    }
    const app = await createApp(access, { name: "Sales", slug: `sales-${Date.now()}` });
    const renamed = await refusal(updateApp(access, { id: app.id, slug: "admin", base: app.base }));
    expect(renamed.code).toBe("invalid");
  });

  it("changes nothing without the option", async () => {
    const access = await owner(plain);
    const app = await createApp(access, { name: "Settings", slug: "settings" });
    expect(app.slug).toBe("settings");
    const person = await make.user({ email_verified: true });
    const { orgId } = await createOrg(sessionFor(person), plain.directory, { name: "Brand", slug: "brand" });
    expect(orgId).toBeTruthy();
  });
});
