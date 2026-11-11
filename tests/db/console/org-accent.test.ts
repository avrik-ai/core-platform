/**
 * Org customization (feature 007, task T060, FR-031, research R14): with the brand's orgCustomization, an admin who may
 * manage settings sets a contrast-checked accent, stored lowercase and audited. Without it, any accent is refused.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import { getOrgSettings, updateOrgSettings } from "../../../src/server/directory/orgs.ts";
import {
  accessFor,
  auditActions,
  builtInRole,
  createTestDirectory,
  type TestDirectory,
  worlds,
} from "../directory/helpers.ts";
import { migratedDatabase } from "../helpers.ts";

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CorePlatformAdminError) return error;
    throw error;
  }
  throw new Error("Expected a refusal");
}

describe("org accent colors", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);
  let customizable: TestDirectory;
  let fixed: TestDirectory;

  beforeAll(async () => {
    customizable = createTestDirectory(database(), { orgCustomization: {} });
    fixed = createTestDirectory(database());
    await customizable.authz.syncBuiltIns();
  });

  async function admin(setup: TestDirectory) {
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-admin"), user: user.id });
    return { org, access: accessFor(setup, user, org.id) };
  }

  it("saves a readable accent lowercase, and audits old and new values", async () => {
    const { org, access } = await admin(customizable);
    const { base } = await getOrgSettings(access);
    const saved = await updateOrgSettings(access, { accentColor: "#1D4ED8", base });
    expect(saved.accentColor).toBe("#1d4ed8");
    expect(await auditActions(database, org.id)).toContain("platform:org:updated");
    const [record] = await database().query<{ details: { before: unknown; after: unknown } }>(
      "select details from core_platform.audit_log where org_id = $1 and action = 'platform:org:updated' order by at desc limit 1",
      [org.id],
    );
    expect(record?.details).toMatchObject({ before: { accentColor: null }, after: { accentColor: "#1d4ed8" } });
  });

  it.each(["#ffff00", "#f5f5f5", "#22c55e"])("refuses %s, with a message on the field", async (color) => {
    const { access } = await admin(customizable);
    const { base } = await getOrgSettings(access);
    const error = await refusal(updateOrgSettings(access, { accentColor: color, base }));
    expect(error.code).toBe("invalid");
    expect(error.detail?.fields?.[0]?.path).toBe("accentColor");
  });

  it("clears the accent with null", async () => {
    const { access } = await admin(customizable);
    let { base } = await getOrgSettings(access);
    ({ base } = await updateOrgSettings(access, { accentColor: "#1d4ed8", base }));
    expect((await updateOrgSettings(access, { accentColor: null, base })).accentColor).toBeNull();
  });

  it("refuses any accent where the console doesn't allow org customization", async () => {
    const { access } = await admin(fixed);
    const { base } = await getOrgSettings(access);
    const error = await refusal(updateOrgSettings(access, { accentColor: "#1d4ed8", base }));
    expect(error.code).toBe("invalid");
    expect(error.detail?.fields?.[0]?.path).toBe("accentColor");
    // Saving the settings as read, with no accent, still works there.
    expect((await updateOrgSettings(access, { accentColor: null, base })).accentColor).toBeNull();
  });
});
