/**
 * Licensing an extension's feature (feature 012, US5, task T050, FR-010, FR-026, research R10): the feature is a
 * module_registry row of kind `extension`; without a license its `read` and `remove` actions work and `change` is
 * refused; an active license allows all three; past grace only `change` is refused again; and the Admin items take the
 * platform's groups. Sign-in and compiled rules don't go through these actions, so the license never stops them. The
 * extension's rule kinds are licensed too: without the license for changes, a permission set can keep or remove their
 * conditions but not add or change one, in a save or a rollback.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { defineModule } from "../../../src/platform/module/define-module.ts";
import { rollbackPermissionSet, savePermissionSet } from "../../../src/server/authz/admin-sets.ts";
import { buildRouteTable } from "../../../src/server/console/routes.ts";
import { createProvisioningApi } from "../../../src/server/directory/provisioning.ts";
import { testExtension } from "../../extensions/test-extension.ts";
import { fakeModule } from "../../unit/console/helpers.ts";
import { asUser, builtInRole, createTestAuthz, demoRule, type TestAuthz, worlds } from "../authz/helpers.ts";
import { migratedDatabase } from "../helpers.ts";

const DAY = 86_400_000;

describe("an extension's licensed feature", () => {
  const database = migratedDatabase();
  const { world, assign, make } = worlds(database);
  let setup: TestAuthz;
  beforeAll(async () => {
    setup = createTestAuthz(database(), { extensions: [testExtension] });
    await setup.authz.syncBuiltIns();
  });

  const grant = (orgId: unknown, endsInDays: number, readOnlyDays = 30) =>
    database().query(
      `insert into core_platform.entitlements (id, org_id, module_id, expires_at, grace_days, read_only_days)
       values (gen_random_uuid(), $1, 'test-enterprise', $2, 0, $3)
       on conflict (org_id, module_id) do update set expires_at = excluded.expires_at,
         grace_days = excluded.grace_days, read_only_days = excluded.read_only_days`,
      [orgId, new Date(Date.now() + endsInDays * DAY), readOnlyDays],
    );

  async function securityAdmin() {
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("platform:security-admin"), user: user.id });
    const can = async (verb: "read" | "remove" | "manage") =>
      asUser(setup.authz, user, org.id).check(`platform:testext:${verb}`, { type: "platform::Org" });
    return { org, user, can };
  }

  it("is registered as a module_registry row of kind extension", async () => {
    const rows = await database().query(
      "select kind, actions from core_platform.module_registry where module_id = 'test-enterprise'",
    );
    expect(rows).toEqual([{ kind: "extension", actions: [] }]);
  });

  it("lets read and remove work without a license, and refuses change", async () => {
    const { can } = await securityAdmin();
    expect([await can("read"), await can("remove"), await can("manage")]).toEqual([true, true, false]);
  });

  it("allows everything while licensed, and only change stops past grace", async () => {
    const { org, can } = await securityAdmin();
    await grant(org.id, 100);
    expect([await can("read"), await can("remove"), await can("manage")]).toEqual([true, true, true]);
    await grant(org.id, -1);
    expect([await can("read"), await can("remove"), await can("manage")]).toEqual([true, true, false]);
    await grant(org.id, -100, 30);
    expect([await can("read"), await can("remove"), await can("manage")]).toEqual([true, true, false]);
  });

  it("gives an Auditor reading only, and Org Owners everything", async () => {
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("platform:auditor"), user: user.id });
    const auditor = asUser(setup.authz, user, org.id);
    expect(await auditor.check("platform:testext:read", { type: "platform::Org" })).toBe(true);
    expect(await auditor.check("platform:testext:remove", { type: "platform::Org" })).toBe(false);
    const owner = await make.user();
    await make.orgMember(org.id, owner.id);
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: owner.id });
    await grant(org.id, 100);
    expect(await asUser(setup.authz, owner, org.id).check("platform:testext:manage", { type: "platform::Org" })).toBe(
      true,
    );
  });

  it("keeps provisioning working with no license (FR-026)", async () => {
    const { org, user } = await world();
    const provisioning = createProvisioningApi(database().db as never, testExtension);
    await provisioning.addMember(String(org.id), String(user.id), "testext:conn-1", {
      action: "platform:testext:member-provisioned",
    });
    const [member] = await database().query(
      "select managed_by from core_platform.org_members where org_id = $1 and user_id = $2",
      [org.id, user.id],
    );
    expect(member).toEqual({ managed_by: "testext:conn-1" });
  });

  describe("its rule kinds", () => {
    const sandbox = { kind: "match", name: "environment", values: ["sandbox"] };
    const production = { kind: "match", name: "environment", values: ["production"] };
    async function owner() {
      const { org, user } = await world();
      await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
      return { org, access: asUser(setup.authz, user, org.id) };
    }
    const draft = (conditions: Record<string, unknown>[], baseVersion: number | null, id?: string) => ({
      ...(id ? { id } : {}),
      kind: "role" as const,
      name: "Sandbox projects",
      rules: [demoRule({ conditions: conditions as never })],
      baseVersion,
    });

    it("refuses their conditions without a license, and allows them with one", async () => {
      const { org, access } = await owner();
      await expect(savePermissionSet(access, draft([sandbox], null))).rejects.toMatchObject({
        code: "module-not-entitled",
        message: expect.stringContaining('"Attribute is" conditions need a license that includes test-enterprise'),
      });
      await grant(org.id, 100);
      const saved = await savePermissionSet(access, draft([sandbox], null));
      expect(saved.version.rules[0]?.conditions).toEqual([sandbox]);
    });

    it("keeps and removes conditions past grace, but doesn't add or change them, or roll back to them", async () => {
      const { org, access } = await owner();
      await grant(org.id, 100);
      const first = await savePermissionSet(access, draft([sandbox, { kind: "owner" }], null));
      await grant(org.id, -1);
      const save = (conditions: Record<string, unknown>[], base: number) =>
        savePermissionSet(access, draft(conditions, base, first.id));
      // Saved again as it is, with a condition removed, and with conditions changed or added.
      const same = await save([sandbox, { kind: "owner" }], 1);
      const fewer = await save([{ kind: "owner" }], same.version.version);
      await expect(save([production], fewer.version.version)).rejects.toMatchObject({ code: "module-read-only" });
      await expect(save([{ kind: "owner" }, sandbox], fewer.version.version)).rejects.toMatchObject({
        code: "module-read-only",
      });
      await expect(
        rollbackPermissionSet(access, { id: first.id, toVersion: 1, baseVersion: fewer.version.version }),
      ).rejects.toMatchObject({ code: "module-read-only" });
      const none = await save([], fewer.version.version);
      expect(none.version.rules[0]?.conditions).toEqual([]);
    });
  });

  it("puts the extension's Admin items in the platform's groups", () => {
    const table = buildRouteTable([defineModule(fakeModule("notes"))], { extensions: [testExtension] });
    const items = table.admin.filter((item) => item.extension);
    expect(items.map((item) => [item.group, item.path, item.action])).toEqual([
      ["Security", "security/test-settings", "platform:testext:read"],
      ["Organization", "org/test-domains", "platform:testext:read"],
    ]);
  });
});
