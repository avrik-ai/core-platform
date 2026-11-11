/**
 * Changing and disconnecting accounts (006 task T038; US4, FR-018 to FR-021, research R12): names, Apps, regions,
 * stale edits, disconnecting with effect on the next request, removed Apps, deleted orgs, and audit.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import { cloudAccess } from "../../../src/server/cloud/access.ts";
import { disconnectCloudAccount, testCloudAccount, updateCloudAccount } from "../../../src/server/cloud/accounts.ts";
import { startCloudConnection } from "../../../src/server/cloud/connections.ts";
import { createApp } from "../../../src/server/directory/apps.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditActions, cloudWorlds, connectAccount, createTestCloud, type TestCloud } from "./helpers.ts";

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof CorePlatformAdminError) return error.code;
    throw error;
  }
};

const DEPLOY = "demo:cloudaccount:deploy";

describe("changing cloud accounts", () => {
  const database = migratedDatabase();
  let setup: TestCloud;
  const worlds = cloudWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestCloud(database());
    await setup.authz.syncBuiltIns();
  });

  async function world() {
    const base = await worlds.org();
    const support = await worlds.make.app(base.org.id, { name: "Support" });
    await database().query(`update core_platform.apps set enabled_modules = '["demo"]' where id = $1`, [support.id]);
    const editor = await base.member([{ role: "demo:editor" }]);
    const use = (appId: unknown, accountId: string) =>
      code(cloudAccess(base.as(editor, appId), { accountId, action: DEPLOY }));
    return { ...base, support, editor, use };
  }

  it("renames, refusing a name in use ignoring case", async () => {
    const { org, ownerAccess } = await world();
    const { summary } = await connectAccount(ownerAccess, { name: "Prod" });
    await connectAccount(ownerAccess, { name: "Dev" });
    expect(
      await code(updateCloudAccount(ownerAccess, { accountId: summary.id, base: summary.base, name: "dev" })),
    ).toBe("taken");
    const renamed = await updateCloudAccount(ownerAccess, {
      accountId: summary.id,
      base: summary.base,
      name: "Production",
    });
    expect(renamed.name).toBe("Production");
    const [change] = await database().query(
      "select details from core_platform.audit_log where org_id = $1 and action = 'cloudaccount.updated'",
      [org.id],
    );
    expect(change?.details).toMatchObject({ before: { name: "Prod" }, after: { name: "Production" } });
  });

  it("changes which Apps an account serves, effective on the next request", async () => {
    const { ownerAccess, sales, marketing, support, use } = await world();
    const { summary } = await connectAccount(ownerAccess);
    expect(await use(marketing.id, summary.id)).toBe("ok");
    const two = await updateCloudAccount(ownerAccess, {
      accountId: summary.id,
      base: summary.base,
      scope: { kind: "apps", appIds: [String(sales.id), String(support.id)] },
    });
    expect(await use(marketing.id, summary.id)).toBe("not-found");
    expect(await use(support.id, summary.id)).toBe("ok");
    await updateCloudAccount(ownerAccess, {
      accountId: summary.id,
      base: two.base,
      scope: { kind: "apps", appIds: [String(sales.id)] },
    });
    expect(await use(support.id, summary.id)).toBe("not-found");
    expect(await use(sales.id, summary.id)).toBe("ok");
  });

  it("refuses an empty App list, other orgs' or removed Apps, region conflicts and stale edits", async () => {
    const { ownerAccess, sales } = await world();
    const other = await worlds.org();
    const { summary } = await connectAccount(ownerAccess);
    const update = (changes: Record<string, unknown>, base = summary.base) =>
      code(updateCloudAccount(ownerAccess, { accountId: summary.id, base, ...changes }));
    expect(await update({ scope: { kind: "apps", appIds: [] } })).toBe("invalid");
    expect(await update({ scope: { kind: "apps", appIds: [String(other.sales.id)] } })).toBe("invalid");
    await database().query("update core_platform.apps set removed_at = now() where id = $1", [sales.id]);
    expect(await update({ scope: { kind: "apps", appIds: [String(sales.id)] } })).toBe("invalid");
    expect(await update({ defaultRegion: "us-east-1", allowedRegions: ["eu-west-1"] })).toBe("invalid");
    expect(await update({ name: "New" }, "stale-base")).toBe("stale");
    // A check or use changes nothing an admin edits, so an open form isn't stale.
    await testCloudAccount(ownerAccess, { accountId: summary.id });
    expect(await update({ name: "After a test" })).toBe("ok");
  });

  it("disconnects after the name is confirmed: next requests are not found, even with reused access", async () => {
    const { org, ownerAccess, sales, use } = await world();
    const { summary } = await connectAccount(ownerAccess, { name: "Prod" });
    expect(await use(sales.id, summary.id)).toBe("ok");
    expect(
      await code(
        disconnectCloudAccount(ownerAccess, { accountId: summary.id, base: summary.base, confirmName: "prod" }),
      ),
    ).toBe("invalid");
    const done = await disconnectCloudAccount(ownerAccess, {
      accountId: summary.id,
      base: summary.base,
      confirmName: "Prod",
    });
    expect(done.status).toBe("disconnected");
    expect(await use(sales.id, summary.id)).toBe("not-found");
    expect(await code(testCloudAccount(ownerAccess, { accountId: summary.id }))).toBe("invalid");
    // The name is free again.
    expect(await code(connectAccount(ownerAccess, { name: "Prod" }))).toBe("ok");
    expect(await auditActions(database, org.id)).toEqual(expect.arrayContaining(["cloudaccount.disconnected"]));
  });

  it("keeps an account usable from its other Apps when one is removed, and restores access with the App", async () => {
    const { ownerAccess, sales, support, use } = await world();
    const both = (
      await connectAccount(ownerAccess, { scope: { kind: "apps", appIds: [String(sales.id), String(support.id)] } })
    ).summary;
    const salesOnly = (await connectAccount(ownerAccess, { scope: { kind: "apps", appIds: [String(sales.id)] } }))
      .summary;
    await database().query("update core_platform.apps set removed_at = now() where id = $1", [sales.id]);
    expect(await use(support.id, both.id)).toBe("ok");
    expect(await use(sales.id, both.id)).toBe("not-found");
    expect(await use(support.id, salesOnly.id)).toBe("not-found");
    await database().query("update core_platform.apps set removed_at = null where id = $1", [sales.id]);
    expect(await use(sales.id, salesOnly.id)).toBe("ok");
  });

  it("gives Apps created later org-wide accounts, but not accounts limited to chosen Apps", async () => {
    const { org, ownerAccess, sales, use } = await world();
    const shared = (await connectAccount(ownerAccess)).summary;
    const limited = (await connectAccount(ownerAccess, { scope: { kind: "apps", appIds: [String(sales.id)] } }))
      .summary;
    // Created as products create Apps (feature 005), with the demo module on.
    const later = await createApp(ownerAccess, {
      name: "Later",
      slug: `later-${String(org.id).slice(-6)}`,
      modules: ["demo"],
    });
    expect(await use(later.id, shared.id)).toBe("ok");
    expect(await use(later.id, limited.id)).toBe("not-found");
  });

  it("refuses every cloud function in an org scheduled for deletion", async () => {
    const { org, ownerAccess, sales, use } = await world();
    const { summary } = await connectAccount(ownerAccess);
    await database().query(
      "update core_platform.orgs set removed_at = now(), restorable_until = now() + interval '30 days' where id = $1",
      [org.id],
    );
    expect(await use(sales.id, summary.id)).toBe("not-found");
    expect(await code(testCloudAccount(ownerAccess, { accountId: summary.id }))).toBe("not-found");
    expect(await code(updateCloudAccount(ownerAccess, { accountId: summary.id, base: summary.base, name: "X" }))).toBe(
      "not-found",
    );
    expect(await code(startCloudConnection(ownerAccess, { provider: "aws", name: "X", scope: { kind: "org" } }))).toBe(
      "not-found",
    );
  });

  it("is not found for App Admins changing or disconnecting", async () => {
    const { ownerAccess, sales, member, as } = await world();
    const { summary } = await connectAccount(ownerAccess, { scope: { kind: "apps", appIds: [String(sales.id)] } });
    const appAdmin = as(await member([{ role: "platform:app-admin", app: sales.id }]), sales.id);
    expect(await code(updateCloudAccount(appAdmin, { accountId: summary.id, base: summary.base, name: "X" }))).toBe(
      "not-found",
    );
    expect(
      await code(
        disconnectCloudAccount(appAdmin, { accountId: summary.id, base: summary.base, confirmName: summary.name }),
      ),
    ).toBe("not-found");
  });
});
