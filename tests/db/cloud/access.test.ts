/**
 * Products using accounts (006 task T030; US3, FR-012 to FR-017, research R8, R9): who gets temporary access, the same
 * not found for every refusal, one audit record per request without credentials, regions, durations, reuse, provider
 * failures, the picker list, and the routes for backends.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import { cloudAccess, usableCloudAccounts } from "../../../src/server/cloud/access.ts";
import { disconnectCloudAccount, updateCloudAccount } from "../../../src/server/cloud/accounts.ts";
import { CloudUnavailableError } from "../../../src/server/cloud/errors.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  asServiceAccount,
  awsAccount,
  cloudWorlds,
  connectAccount,
  createTestCloud,
  roleArn,
  type TestCloud,
} from "./helpers.ts";

const DEPLOY = "demo:cloudaccount:deploy";

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof CorePlatformAdminError) return error.code;
    if (error instanceof CloudUnavailableError) return error.code;
    throw error;
  }
};

describe("products using cloud accounts", () => {
  const database = migratedDatabase();
  let setup: TestCloud;
  const worlds = cloudWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestCloud(database());
    await setup.authz.syncBuiltIns();
  });

  async function world() {
    const base = await worlds.org();
    const sales = String(base.sales.id);
    const marketing = String(base.marketing.id);
    const editor = await base.member([{ role: "demo:editor", app: sales }]);
    const viewer = await base.member([{ role: "demo:viewer", app: sales }]);
    const orgEditor = await base.member([{ role: "demo:editor" }]);
    const shared = (await connectAccount(base.ownerAccess, { name: "Shared" })).summary;
    const salesOnly = (
      await connectAccount(base.ownerAccess, { name: "Sales", scope: { kind: "apps", appIds: [sales] } })
    ).summary;
    const marketingOnly = (
      await connectAccount(base.ownerAccess, { name: "Marketing", scope: { kind: "apps", appIds: [marketing] } })
    ).summary;
    return {
      ...base,
      editor,
      viewer,
      orgEditor,
      shared,
      salesOnly,
      marketingOnly,
      salesId: sales,
      marketingId: marketing,
    };
  }

  const records = (orgId: unknown) =>
    database().query<{
      action: string;
      resource_type: string;
      resource_id: string;
      decision: string;
      details: Record<string, unknown>;
      app_id: string | null;
    }>(
      "select action, resource_type, resource_id, decision, details, app_id from core_platform.audit_log where org_id = $1 and kind = 'authorization' and details->>'purpose' = 'cloud account access' order by at, id",
      [orgId],
    );

  it("gives an App's deployers temporary access to accounts available there", async () => {
    const { as, editor, orgEditor, shared, salesOnly, salesId, marketingId } = await world();
    const access = await cloudAccess(as(editor, salesId), { accountId: shared.id, action: DEPLOY });
    expect(access).toMatchObject({
      provider: "aws",
      accountId: shared.id,
      providerAccountId: shared.providerAccountId,
    });
    expect(access.aws.accessKeyId).toMatch(/^SIMULATED/);
    const lifetime = new Date(access.expiresAt).getTime() - Date.now();
    expect(lifetime).toBeGreaterThan(14 * 60_000);
    expect(lifetime).toBeLessThanOrEqual(15 * 60_000);
    expect(await code(cloudAccess(as(editor, salesId), { accountId: salesOnly.id, action: DEPLOY }))).toBe("ok");
    expect(await code(cloudAccess(as(orgEditor, marketingId), { accountId: shared.id, action: DEPLOY }))).toBe("ok");
  });

  it("is the same not found for every refusal, and records each request once", async () => {
    const { org, as, editor, viewer, shared, salesOnly, marketingOnly, salesId, marketingId, ownerAccess } =
      await world();
    const before = (await records(org.id)).length;
    // Each attempt starts only when awaited, so a refusal is never an unhandled rejection.
    const attempts: (() => Promise<unknown>)[] = [
      () => cloudAccess(as(viewer, salesId), { accountId: shared.id, action: DEPLOY }),
      () => cloudAccess(as(editor, marketingId), { accountId: shared.id, action: DEPLOY }),
      () => cloudAccess(as(editor, salesId), { accountId: marketingOnly.id, action: DEPLOY }),
      () => cloudAccess(as(editor), { accountId: shared.id, action: DEPLOY }),
      () => cloudAccess(as(editor, salesId), { accountId: shared.id, action: "demo:project:read" }),
      () => cloudAccess(as(editor, salesId), { accountId: "00000000-0000-0000-0000-000000000000", action: DEPLOY }),
      () => cloudAccess(as(editor, salesId), { accountId: "not-an-id", action: DEPLOY }),
    ];
    for (const attempt of attempts) expect(await code(attempt())).toBe("not-found");
    const other = await worlds.org();
    const foreign = (await connectAccount(other.ownerAccess)).summary;
    expect(await code(cloudAccess(as(editor, salesId), { accountId: foreign.id, action: DEPLOY }))).toBe("not-found");
    await disconnectCloudAccount(ownerAccess, {
      accountId: salesOnly.id,
      base: salesOnly.base,
      confirmName: salesOnly.name,
    });
    expect(await code(cloudAccess(as(editor, salesId), { accountId: salesOnly.id, action: DEPLOY }))).toBe("not-found");
    await database().query(`update core_platform.apps set enabled_modules = '[]' where id = $1`, [salesId]);
    expect(await code(cloudAccess(as(editor, salesId), { accountId: shared.id, action: DEPLOY }))).toBe("not-found");
    const rows = (await records(org.id)).slice(before);
    expect(rows).toHaveLength(attempts.length + 3);
    expect(rows.every((row) => row.decision === "deny")).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/SIMULATED|simulated-secret|simulated-session/);
  });

  it("records granted requests with the action, account, App, regions and expiry, but no credentials", async () => {
    const { org, as, editor, shared, salesId } = await world();
    const granted = await cloudAccess(as(editor, salesId), { accountId: shared.id, action: DEPLOY });
    const [row] = (await records(org.id)).slice(-1);
    expect(row).toMatchObject({
      action: DEPLOY,
      resource_type: "demo::CloudAccount",
      resource_id: shared.id,
      decision: "allow",
      app_id: salesId,
      details: { expiresAt: granted.expiresAt, regions: null },
    });
    expect(JSON.stringify(row)).not.toContain(granted.aws.secretAccessKey);
    expect(JSON.stringify(row)).not.toContain(granted.aws.sessionToken);
  });

  it("limits regions to the request, the default region or the allowed ones, and refuses others", async () => {
    const { as, editor, ownerAccess, salesId } = await world();
    const { summary } = await connectAccount(ownerAccess, { allowedRegions: ["eu-west-1", "eu-central-1"] });
    const access = as(editor, salesId);
    expect((await cloudAccess(access, { accountId: summary.id, action: DEPLOY })).regions).toEqual([
      "eu-central-1",
      "eu-west-1",
    ]);
    expect(setup.simulator.lastAssume?.regions).toEqual(["eu-central-1", "eu-west-1"]);
    expect(
      (await cloudAccess(access, { accountId: summary.id, action: DEPLOY, regions: ["eu-west-1"] })).regions,
    ).toEqual(["eu-west-1"]);
    expect(await code(cloudAccess(access, { accountId: summary.id, action: DEPLOY, regions: ["us-east-1"] }))).toBe(
      "not-found",
    );
    const withDefault = (await connectAccount(ownerAccess, { defaultRegion: "ap-south-1" })).summary;
    expect((await cloudAccess(access, { accountId: withDefault.id, action: DEPLOY })).regions).toEqual(["ap-south-1"]);
  });

  it("keeps durations between 900 and 3600 seconds", async () => {
    const { as, editor, shared, salesId } = await world();
    const access = as(editor, salesId);
    expect(await code(cloudAccess(access, { accountId: shared.id, action: DEPLOY, durationSeconds: 600 }))).toBe(
      "invalid",
    );
    expect(await code(cloudAccess(access, { accountId: shared.id, action: DEPLOY, durationSeconds: 7200 }))).toBe(
      "invalid",
    );
    expect(
      await code(
        cloudAccess(as((await world()).viewer, salesId), {
          accountId: shared.id,
          action: DEPLOY,
          durationSeconds: 600,
        }),
      ),
    ).toBe("not-found");
  });

  it("reuses access for the same caller, but authorizes and checks availability every time", async () => {
    const { as, editor, ownerAccess, salesId } = await world();
    const { summary } = await connectAccount(ownerAccess);
    const access = as(editor, salesId);
    const before = setup.simulator.assumeCount;
    const first = await cloudAccess(access, { accountId: summary.id, action: DEPLOY });
    const second = await cloudAccess(access, { accountId: summary.id, action: DEPLOY });
    expect(second.aws.accessKeyId).toBe(first.aws.accessKeyId);
    expect(setup.simulator.assumeCount).toBe(before + 1);
    expect(setup.simulator.lastAssume?.sourceIdentity).toBe(`u-${editor.id}`);
    expect(setup.simulator.lastAssume?.sessionName).toMatch(/^avrik-demo-/);
    await updateCloudAccount(ownerAccess, { accountId: summary.id, base: summary.base, allowedRegions: ["eu-west-1"] });
    expect((await cloudAccess(access, { accountId: summary.id, action: DEPLOY })).regions).toEqual(["eu-west-1"]);
    const [row] = await database().query("select last_used_at from core_platform.cloud_accounts where id = $1", [
      summary.id,
    ]);
    expect(row?.last_used_at).toBeInstanceOf(Date);
  });

  it("answers unavailable when the provider refuses after the checks pass, and marks the account", async () => {
    const { as, editor, ownerAccess, salesId } = await world();
    const account = awsAccount();
    const { summary } = await connectAccount(ownerAccess, { account });
    setup.simulator.setRole(roleArn(account), { kind: "refused" });
    expect(await code(cloudAccess(as(editor, salesId), { accountId: summary.id, action: DEPLOY }))).toBe("unavailable");
    const [row] = await database().query("select status from core_platform.cloud_accounts where id = $1", [summary.id]);
    expect(row?.status).toBe("error");
    // An account in error is still tried, and keeps answering unavailable while the provider refuses.
    expect(await code(cloudAccess(as(editor, salesId), { accountId: summary.id, action: DEPLOY }))).toBe("unavailable");
    setup.simulator.setRole(roleArn(account), { kind: "unreachable" });
    expect(await code(cloudAccess(as(editor, salesId), { accountId: summary.id, action: DEPLOY }))).toBe("unavailable");
  });

  it("lists the accounts a caller may use for an action, with only what a picker needs", async () => {
    const { as, editor, viewer, salesId, ownerAccess } = await world();
    const usable = await usableCloudAccounts(as(editor, salesId), { action: DEPLOY });
    expect(usable.map((account) => account.name)).toEqual(["Sales", "Shared"]);
    expect(Object.keys(usable[0] ?? {}).sort()).toEqual(
      ["allowedRegions", "defaultRegion", "id", "name", "provider", "providerAccountId", "simulated", "usable"].sort(),
    );
    expect(await usableCloudAccounts(as(viewer, salesId), { action: DEPLOY })).toEqual([]);
    expect(await code(usableCloudAccounts(as(editor), { action: DEPLOY }))).toBe("not-found");
    expect(await code(usableCloudAccounts(as(editor, salesId), { action: "demo:project:read" }))).toBe("not-found");
    void ownerAccess;
  });

  it("serves service accounts the same way", async () => {
    const { org, ownerAccess, salesId, shared } = await world();
    const agent = await worlds.make.serviceAccount(org.id);
    await worlds.assign({
      org: org.id,
      role: (await import("./helpers.ts")).builtInRole("demo:editor"),
      serviceAccount: agent.id,
      app: salesId,
    });
    const access = asServiceAccount(setup.authz, agent, org.id, { appId: salesId });
    const granted = await cloudAccess(access, { accountId: shared.id, action: DEPLOY });
    expect(granted.providerAccountId).toBe(shared.providerAccountId);
    expect(setup.simulator.lastAssume?.sourceIdentity).toBe(`s-${agent.id}`);
    void ownerAccess;
  });
});
