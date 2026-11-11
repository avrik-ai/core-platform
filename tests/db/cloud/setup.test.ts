/**
 * Connection setup (006 task T042; US5, FR-022, FR-023): modules and their permissions, the default region, which
 * modules new templates include, stale edits, audit, and who may use it.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import { startCloudConnection } from "../../../src/server/cloud/connections.ts";
import { getCloudSetup, updateCloudSetup } from "../../../src/server/cloud/setup.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditActions, cloudWorlds, createTestCloud, type TestCloud } from "./helpers.ts";

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof CorePlatformAdminError) return error.code;
    throw error;
  }
};

describe("connection setup", () => {
  const database = migratedDatabase();
  let setup: TestCloud;
  const worlds = cloudWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestCloud(database());
    await setup.authz.syncBuiltIns();
  });

  it("lists modules with their permissions and entitlement, and defaults to the entitled ones", async () => {
    const { ownerAccess } = await worlds.org();
    const current = await getCloudSetup(ownerAccess);
    expect(current.providers).toEqual([{ id: "aws", simulated: true, oneClick: false }]);
    expect(current.modules).toEqual([
      {
        id: "demo",
        label: "Demo",
        entitled: true,
        permissions: [
          expect.objectContaining({ actions: ["cloudformation:CreateStack", "cloudformation:DescribeStacks"] }),
        ],
      },
    ]);
    expect(current.templateModules).toEqual(["demo"]);
    expect(current.defaultRegion).toBeNull();
    expect(current.grants.map((grant) => grant.module)).toEqual([null, "demo"]);
  });

  it("changes the default region and template modules for new connections, and audits it", async () => {
    const { org, ownerAccess } = await worlds.org();
    const current = await getCloudSetup(ownerAccess);
    const updated = await updateCloudSetup(ownerAccess, {
      base: current.base,
      defaultRegion: "eu-west-1",
      templateModules: [],
    });
    expect(updated.defaultRegion).toBe("eu-west-1");
    expect(updated.templateModules).toEqual([]);
    expect(JSON.parse(updated.template?.body ?? "{}").Resources.AccessRole.Properties.Policies).toHaveLength(1);
    const started = await startCloudConnection(ownerAccess, { provider: "aws", name: "New", scope: { kind: "org" } });
    expect(started.defaultRegion).toBe("eu-west-1");
    expect(started.grants.map((grant) => grant.module)).toEqual([null]);
    expect(await auditActions(database, org.id)).toEqual(expect.arrayContaining(["cloudaccount.setup_updated"]));
    const reset = await updateCloudSetup(ownerAccess, { base: updated.base, templateModules: null });
    expect(reset.templateModules).toEqual(["demo"]);
  });

  it("refuses unknown modules, bad regions and stale edits", async () => {
    const { ownerAccess } = await worlds.org();
    const current = await getCloudSetup(ownerAccess);
    expect(await code(updateCloudSetup(ownerAccess, { base: current.base, templateModules: ["insights"] }))).toBe(
      "invalid",
    );
    expect(await code(updateCloudSetup(ownerAccess, { base: current.base, templateModules: ["paid"] }))).toBe(
      "invalid",
    );
    expect(await code(updateCloudSetup(ownerAccess, { base: current.base, defaultRegion: "Europe" }))).toBe("invalid");
    await updateCloudSetup(ownerAccess, { base: current.base, defaultRegion: "eu-west-1" });
    expect(await code(updateCloudSetup(ownerAccess, { base: current.base, defaultRegion: "us-east-1" }))).toBe("stale");
  });

  it("is not found for App Admins and Auditors", async () => {
    const { member, as, sales } = await worlds.org();
    const appAdmin = await member([{ role: "platform:app-admin", app: sales.id }]);
    const auditor = await member([{ role: "platform:auditor" }]);
    for (const person of [as(appAdmin, sales.id), as(auditor)]) {
      expect(await code(getCloudSetup(person))).toBe("not-found");
      expect(await code(updateCloudSetup(person, { base: "x" }))).toBe("not-found");
    }
  });
});
