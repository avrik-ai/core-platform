/**
 * Service accounts (008 task T012; US1 scenarios 1, 2, 7, 8 and 9; FR-001 to FR-003, FR-013): who may create, see and
 * change which ones, names, limits and stale edits, disabling, removing, roles within an App, and the audit trail.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { authenticateRequest } from "../../../src/server/auth/identity.ts";
import { assignRole } from "../../../src/server/authz/admin.ts";
import { effectivePermissions } from "../../../src/server/authz/explain.ts";
import { listAppMembers } from "../../../src/server/directory/apps.ts";
import { createKey } from "../../../src/server/keys/keys.ts";
import {
  getServiceAccount,
  listServiceAccounts,
  removeServiceAccount,
  setServiceAccountStatus,
  updateServiceAccount,
} from "../../../src/server/keys/service-accounts.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  auditActions,
  builtInRole,
  code,
  createTestKeys,
  keysWorlds,
  makeServiceAccount,
  type TestKeys,
  uniqueName,
} from "./helpers.ts";

const MISSING = "00000000-0000-4000-8000-000000000001";

describe("service accounts", () => {
  const database = migratedDatabase();
  let setup: TestKeys;
  const worlds = keysWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestKeys(database());
    await setup.authz.syncBuiltIns();
  });

  const bearer = (key: string) =>
    new Request(`${BASE_URL}/api/things`, { headers: { authorization: `Bearer ${key}` } });

  it("lets an Org Admin create org and App service accounts with no roles and no keys (scenario 1)", async () => {
    const { org, sales, as, orgAdmin } = await worlds.org();
    const admin = as(await orgAdmin());
    const orgWide = await makeServiceAccount(admin, { name: "Insights MCP server" });
    const inApp = await makeServiceAccount(admin, { name: "CloudOps deploy", appId: sales.id });
    expect(orgWide).toMatchObject({ appId: null, status: "active", roles: [], usableKeys: 0, lastUsedAt: null });
    expect(inApp).toMatchObject({ appId: sales.id, appName: "Sales", roles: [], usableKeys: 0 });
    const list = await listServiceAccounts(admin);
    expect(list.canManageOrg).toBe(true);
    expect(list.items.map((item) => item.name)).toEqual(["CloudOps deploy", "Insights MCP server"]);
    expect(await auditActions(database, org.id)).toEqual(
      expect.arrayContaining(["platform:serviceaccount:created", "platform:serviceaccount:created"]),
    );
  });

  it("lets App Admins manage only their App's service accounts (scenario 9, FR-001b)", async () => {
    const { sales, marketing, as, ownerAccess, appAdmin } = await worlds.org();
    const salesAdmin = as(await appAdmin(sales));
    const orgWide = await makeServiceAccount(ownerAccess);
    const others = await makeServiceAccount(ownerAccess, { appId: marketing.id });
    const own = await makeServiceAccount(salesAdmin, { appId: sales.id });
    expect(own.appId).toBe(sales.id);

    // Only in their App, and never for the org or another App.
    expect(await code(makeServiceAccount(salesAdmin))).toBe("not-found");
    expect(await code(makeServiceAccount(salesAdmin, { appId: marketing.id }))).toBe("not-found");

    const list = await listServiceAccounts(salesAdmin);
    expect(list.canManageOrg).toBe(false);
    expect(list.items.map((item) => item.id)).toEqual([own.id]);
    expect(await code(listServiceAccounts(salesAdmin, { appId: String(marketing.id) }))).toBe("not-found");
    expect((await getServiceAccount(salesAdmin, own.id)).canManage).toBe(true);
    for (const hidden of [orgWide, others]) {
      expect(await code(getServiceAccount(salesAdmin, hidden.id))).toBe("not-found");
      expect(await code(updateServiceAccount(salesAdmin, hidden.id, { name: "X", base: hidden.base }))).toBe(
        "not-found",
      );
      expect(await code(setServiceAccountStatus(salesAdmin, hidden.id, { status: "disabled" }))).toBe("not-found");
      expect(await code(removeServiceAccount(salesAdmin, hidden.id, { confirmKeys: 0 }))).toBe("not-found");
      expect(await code(createKey(salesAdmin, hidden.id, { name: "K", days: 30 }))).toBe("not-found");
    }
    const renamed = await updateServiceAccount(salesAdmin, own.id, { name: uniqueName("Renamed"), base: own.base });
    expect(renamed.name).toMatch(/^Renamed/);
  });

  it("is not found everywhere for a member, an Auditor and another org's admin", async () => {
    const { as, ownerAccess, member, auditor } = await worlds.org();
    const other = await worlds.org();
    const account = await makeServiceAccount(ownerAccess);
    for (const access of [as(await member()), as(await auditor()), other.ownerAccess]) {
      expect(await code(listServiceAccounts(access))).toBe(access === other.ownerAccess ? "ok" : "not-found");
      expect(await code(getServiceAccount(access, account.id))).toBe("not-found");
      expect(await code(getServiceAccount(access, MISSING))).toBe("not-found");
      expect(await code(getServiceAccount(access, "not-an-id"))).toBe("not-found");
      expect(await code(updateServiceAccount(access, account.id, { name: "X", base: account.base }))).toBe("not-found");
      expect(await code(setServiceAccountStatus(access, account.id, { status: "disabled" }))).toBe("not-found");
      expect(await code(removeServiceAccount(access, account.id, { confirmKeys: 0 }))).toBe("not-found");
    }
    expect((await listServiceAccounts(other.ownerAccess)).items).toEqual([]);
  });

  it("refuses duplicate names, a stale base, and the 501st service account (FR-013)", async () => {
    const { org, sales, ownerAccess } = await worlds.org();
    const first = await makeServiceAccount(ownerAccess, { name: "Ingest" });
    expect(await code(makeServiceAccount(ownerAccess, { name: "ingest" }))).toBe("taken");
    // Names are unique across the org, App service accounts included.
    expect(await code(makeServiceAccount(ownerAccess, { name: "INGEST", appId: sales.id }))).toBe("taken");
    expect(await code(makeServiceAccount(ownerAccess, { name: "  " }))).toBe("invalid");
    expect(await code(makeServiceAccount(ownerAccess, { name: "Bad\u0007name" }))).toBe("invalid");

    const changed = await updateServiceAccount(ownerAccess, first.id, { description: "Loads data", base: first.base });
    expect(changed.description).toBe("Loads data");
    expect(await code(updateServiceAccount(ownerAccess, first.id, { name: "Other", base: first.base }))).toBe("stale");
    expect(
      await code(updateServiceAccount(ownerAccess, first.id, { description: "x".repeat(1001), base: changed.base })),
    ).toBe("invalid");

    await database().query(
      `insert into core_platform.service_accounts (id, org_id, name)
       select gen_random_uuid(), $1, 'Bulk ' || n from generate_series(1, 499) n`,
      [org.id],
    );
    expect(await code(makeServiceAccount(ownerAccess))).toBe("limit");
  });

  it("disables and enables, restoring only keys that haven't expired or been revoked (scenario 7)", async () => {
    const { org, ownerAccess } = await worlds.org();
    const account = await makeServiceAccount(ownerAccess);
    const live = await createKey(ownerAccess, account.id, { name: "Live", days: 30 });
    const revoked = await createKey(ownerAccess, account.id, { name: "Revoked", days: 30 });
    const expired = await createKey(ownerAccess, account.id, { name: "Expired", days: 30 });
    await database().query("update core_platform.api_keys set revoked_at = now() where id = $1", [revoked.summary.id]);
    await database().query("update core_platform.api_keys set expires_at = now() - interval '1 minute' where id = $1", [
      expired.summary.id,
    ]);
    expect(await authenticateRequest(setup.directory.auth, bearer(live.key))).not.toBeNull();

    const disabled = await setServiceAccountStatus(ownerAccess, account.id, { status: "disabled" });
    expect(disabled.status).toBe("disabled");
    expect(await authenticateRequest(setup.directory.auth, bearer(live.key))).toBeNull();

    await setServiceAccountStatus(ownerAccess, account.id, { status: "active" });
    expect(await authenticateRequest(setup.directory.auth, bearer(live.key))).not.toBeNull();
    expect(await authenticateRequest(setup.directory.auth, bearer(revoked.key))).toBeNull();
    expect(await authenticateRequest(setup.directory.auth, bearer(expired.key))).toBeNull();
    const actions = await auditActions(database, org.id);
    expect(actions).toContain("platform:serviceaccount:disabled");
    expect(actions).toContain("platform:serviceaccount:enabled");
  });

  it("removes only with the right key count, revoking keys and roles while audit rows still name it (scenario 8)", async () => {
    const { org, sales, ownerAccess } = await worlds.org();
    const account = await makeServiceAccount(ownerAccess, { name: uniqueName("Leaving") });
    const first = await createKey(ownerAccess, account.id, { name: "One", days: 30 });
    await createKey(ownerAccess, account.id, { name: "Two", days: 90 });
    await assignRole(ownerAccess, {
      roleId: builtInRole("demo:viewer"),
      principal: { type: "service_account", id: account.id },
      appId: String(sales.id),
    });
    expect((await getServiceAccount(ownerAccess, account.id)).usableKeys).toBe(2);

    expect(await code(removeServiceAccount(ownerAccess, account.id, { confirmKeys: 1 }))).toBe("invalid");
    expect(await code(removeServiceAccount(ownerAccess, account.id, {} as never))).toBe("invalid");
    await removeServiceAccount(ownerAccess, account.id, { confirmKeys: 2 });

    expect(await code(getServiceAccount(ownerAccess, account.id))).toBe("not-found");
    expect((await listServiceAccounts(ownerAccess)).items.map((item) => item.id)).not.toContain(account.id);
    expect(await authenticateRequest(setup.directory.auth, bearer(first.key))).toBeNull();
    const keys = await database().query<{ revoked: boolean }>(
      "select revoked_at is not null as revoked from core_platform.api_keys where service_account_id = $1",
      [account.id],
    );
    expect(keys.map((key) => key.revoked)).toEqual([true, true]);
    expect(
      await database().query("select 1 from core_platform.role_assignments where service_account_id = $1", [
        account.id,
      ]),
    ).toEqual([]);
    const [removed] = await database().query<{ details: { name: string; keysRevoked: number } }>(
      `select details from core_platform.audit_log
        where org_id = $1 and action = 'platform:serviceaccount:removed' and resource_id = $2`,
      [org.id, account.id],
    );
    expect(removed?.details).toMatchObject({ name: account.name, keysRevoked: 2 });
    const named = await database().query(
      "select 1 from core_platform.audit_log where org_id = $1 and resource_id = $2",
      [org.id, account.id],
    );
    expect(named.length).toBeGreaterThanOrEqual(2);
  });

  it("refuses roles outside an App service account's App (FR-001a, scenario 2)", async () => {
    const { sales, marketing, ownerAccess } = await worlds.org();
    const account = await makeServiceAccount(ownerAccess, { appId: sales.id });
    const principal = { type: "service_account" as const, id: account.id };
    expect(
      await code(
        assignRole(ownerAccess, { roleId: builtInRole("demo:viewer"), principal, appId: String(marketing.id) }),
      ),
    ).toBe("invalid");
    expect(
      await code(assignRole(ownerAccess, { roleId: builtInRole("platform:auditor"), principal, appId: null })),
    ).toBe("invalid");
    const given = await assignRole(ownerAccess, {
      roleId: builtInRole("demo:viewer"),
      principal,
      appId: String(sales.id),
    });
    expect(given.app?.id).toBe(sales.id);
    expect((await getServiceAccount(ownerAccess, account.id)).roles).toEqual([
      { roleName: "Demo Viewer", appName: "Sales" },
    ]);
  });

  it("hides an App's service accounts from App-level managers while the App is removed", async () => {
    const { sales, as, ownerAccess, appAdmin } = await worlds.org();
    const salesAdmin = as(await appAdmin(sales));
    const account = await makeServiceAccount(ownerAccess, { appId: sales.id });
    expect((await listServiceAccounts(salesAdmin)).items.map((item) => item.id)).toEqual([account.id]);

    await database().query("update core_platform.apps set removed_at = now() where id = $1", [sales.id]);
    expect(await code(listServiceAccounts(salesAdmin))).toBe("not-found");
    expect(await code(getServiceAccount(salesAdmin, account.id))).toBe("not-found");
    // Org-level managers still see it.
    expect((await getServiceAccount(ownerAccess, account.id)).id).toBe(account.id);

    await database().query("update core_platform.apps set removed_at = null where id = $1", [sales.id]);
    expect((await listServiceAccounts(salesAdmin)).items.map((item) => item.id)).toEqual([account.id]);
  });

  it("pages, searches and filters the list", async () => {
    const { sales, ownerAccess } = await worlds.org();
    for (const name of ["Alpha", "Bravo", "Charlie", "Delta"]) {
      await makeServiceAccount(ownerAccess, { name, ...(name === "Charlie" ? { appId: sales.id } : {}) });
    }
    const delta = (await listServiceAccounts(ownerAccess, { search: "delt" })).items;
    expect(delta.map((item) => item.name)).toEqual(["Delta"]);
    await setServiceAccountStatus(ownerAccess, delta[0]?.id as string, { status: "disabled" });
    expect((await listServiceAccounts(ownerAccess, { status: "disabled" })).items.map((i) => i.name)).toEqual([
      "Delta",
    ]);
    expect((await listServiceAccounts(ownerAccess, { appId: String(sales.id) })).items.map((i) => i.name)).toEqual([
      "Charlie",
    ]);
    const first = await listServiceAccounts(ownerAccess, { limit: 3 });
    expect(first.items.map((item) => item.name)).toEqual(["Alpha", "Bravo", "Charlie"]);
    const second = await listServiceAccounts(ownerAccess, { limit: 3, cursor: first.next });
    expect(second.items.map((item) => item.name)).toEqual(["Delta"]);
    expect(second.next).toBeNull();
  });

  it("writes each change's audit action", async () => {
    const { org, ownerAccess } = await worlds.org();
    const account = await makeServiceAccount(ownerAccess);
    const updated = await updateServiceAccount(ownerAccess, account.id, {
      name: uniqueName("New"),
      base: account.base,
    });
    await setServiceAccountStatus(ownerAccess, account.id, { status: "disabled" });
    await setServiceAccountStatus(ownerAccess, account.id, { status: "active" });
    await removeServiceAccount(ownerAccess, updated.id, { confirmKeys: 0 });
    expect(
      (await auditActions(database, org.id)).filter((action) => action.startsWith("platform:serviceaccount:")),
    ).toEqual([
      "platform:serviceaccount:created",
      "platform:serviceaccount:updated",
      "platform:serviceaccount:disabled",
      "platform:serviceaccount:enabled",
      "platform:serviceaccount:removed",
    ]);
  });

  it("shows a service account's App role in the App's Members tab and its effective permissions (FR-003)", async () => {
    const { sales, ownerAccess } = await worlds.org();
    const account = await makeServiceAccount(ownerAccess, { appId: sales.id });
    await assignRole(ownerAccess, {
      roleId: builtInRole("demo:viewer"),
      principal: { type: "service_account", id: account.id },
      appId: String(sales.id),
    });
    const members = await listAppMembers(ownerAccess, { id: String(sales.id) });
    expect(members.items.find((item) => item.principal.id === account.id)).toMatchObject({
      principal: { type: "service_account" },
      name: account.name,
      roles: [{ name: "Demo Viewer", scope: "app" }],
    });
    const effective = await effectivePermissions(ownerAccess, {
      principal: { type: "service_account", id: account.id },
      appId: String(sales.id),
      module: "demo",
    });
    const read = effective.modules.flatMap((module) => module.actions).find((a) => a.action === "demo:project:read");
    expect(read?.state).toBe("allowed");
  });
});
