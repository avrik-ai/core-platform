/**
 * Who sees which accounts (006 task T024; FR-001a, FR-008, research R11): org-wide readers see every account, App
 * Admins see those available to their Apps, read-only, and others see none. Search, filters, paging and manager-only
 * fields.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import { getCloudAccount, listCloudAccounts } from "../../../src/server/cloud/accounts.ts";
import { startCloudConnection } from "../../../src/server/cloud/connections.ts";
import { migratedDatabase } from "../helpers.ts";
import { cloudWorlds, connectAccount, createTestCloud, type TestCloud } from "./helpers.ts";

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof CorePlatformAdminError) return error.code;
    throw error;
  }
};

describe("cloud account visibility", () => {
  const database = migratedDatabase();
  let setup: TestCloud;
  const worlds = cloudWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestCloud(database());
    await setup.authz.syncBuiltIns();
  });

  async function orgWithAccounts() {
    const world = await worlds.org();
    const sales = String(world.sales.id);
    const marketing = String(world.marketing.id);
    const shared = (await connectAccount(world.ownerAccess, { name: "Shared" })).summary;
    const salesOnly = (
      await connectAccount(world.ownerAccess, { name: "Sales only", scope: { kind: "apps", appIds: [sales] } })
    ).summary;
    const marketingOnly = (
      await connectAccount(world.ownerAccess, { name: "Marketing only", scope: { kind: "apps", appIds: [marketing] } })
    ).summary;
    const pending = await startCloudConnection(world.ownerAccess, {
      provider: "aws",
      name: "Pending",
      scope: { kind: "org" },
    });
    return { ...world, shared, salesOnly, marketingOnly, pending };
  }

  it("shows Cloud Admins and Auditors every account, and managers the pending connections", async () => {
    const { member, as, pending } = await orgWithAccounts();
    const cloudAdmin = await member([{ role: "platform:cloud-admin" }]);
    const auditor = await member([{ role: "platform:auditor" }]);
    const adminList = await listCloudAccounts(as(cloudAdmin));
    expect(adminList.accounts.map((account) => account.name)).toEqual(["Marketing only", "Sales only", "Shared"]);
    expect(adminList.pending.map((connection) => connection.id)).toEqual([pending.id]);
    expect(adminList.canManage).toBe(true);
    const auditorList = await listCloudAccounts(as(auditor));
    expect(auditorList.accounts).toHaveLength(3);
    expect(auditorList.canManage).toBe(false);
  });

  it("shows an App Admin only the accounts available to their App, read-only", async () => {
    const { member, as, sales, shared, salesOnly, marketingOnly } = await orgWithAccounts();
    const appAdmin = await member([{ role: "platform:app-admin", app: sales.id }]);
    const access = as(appAdmin, sales.id);
    const list = await listCloudAccounts(access);
    expect(list.accounts.map((account) => account.name)).toEqual(["Sales only", "Shared"]);
    expect(list.pending).toEqual([]);
    expect(list.canManage).toBe(false);
    const details = await getCloudAccount(access, { accountId: salesOnly.id });
    expect(details.externalId).toBeNull();
    expect(details.roleArn).toBeNull();
    expect((await getCloudAccount(access, { accountId: shared.id })).name).toBe("Shared");
    expect(await code(getCloudAccount(access, { accountId: marketingOnly.id }))).toBe("not-found");
  });

  it("is not found for members who can't read cloud accounts, and for other orgs' accounts", async () => {
    const { member, as, shared } = await orgWithAccounts();
    const plain = await member([{ role: "demo:editor" }]);
    expect(await code(listCloudAccounts(as(plain)))).toBe("not-found");
    expect(await code(getCloudAccount(as(plain), { accountId: shared.id }))).toBe("not-found");
    const other = await worlds.org();
    expect(await code(getCloudAccount(other.ownerAccess, { accountId: shared.id }))).toBe("not-found");
  });

  it("gives managers the external ID and role ARN, and the check and connection history", async () => {
    const { ownerAccess, shared } = await orgWithAccounts();
    const details = await getCloudAccount(ownerAccess, { accountId: shared.id });
    expect(details.externalId).toMatch(/^avrik-/);
    expect(details.roleArn).toMatch(/^arn:aws:iam::\d{12}:role\/avrik-access$/);
    expect(details.checks.map((check) => check.trigger)).toEqual(["connect"]);
    expect(details.connections).toHaveLength(1);
    expect(details.canManage).toBe(true);
  });

  it("searches by name and account number, filters, and pages without totals", async () => {
    const { ownerAccess, sales, salesOnly } = await orgWithAccounts();
    expect((await listCloudAccounts(ownerAccess, { q: "sales" })).accounts.map((a) => a.name)).toEqual(["Sales only"]);
    expect((await listCloudAccounts(ownerAccess, { q: salesOnly.providerAccountId })).accounts).toHaveLength(1);
    expect((await listCloudAccounts(ownerAccess, { appId: String(sales.id) })).accounts.map((a) => a.name)).toEqual([
      "Sales only",
      "Shared",
    ]);
    expect((await listCloudAccounts(ownerAccess, { status: "error" })).accounts).toEqual([]);
    expect((await listCloudAccounts(ownerAccess, { status: "pending" })).accounts).toEqual([]);
    expect((await listCloudAccounts(ownerAccess, { status: "pending" })).pending).toHaveLength(1);
    const first = await listCloudAccounts(ownerAccess, { limit: 2 });
    expect(first.accounts).toHaveLength(2);
    expect(first.next).not.toBeNull();
    expect(Object.keys(first)).not.toContain("total");
    const second = await listCloudAccounts(ownerAccess, { limit: 2, cursor: first.next });
    expect(second.accounts.map((a) => a.name)).toEqual(["Shared"]);
    expect(second.pending).toEqual([]);
  });
});
