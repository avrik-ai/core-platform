/**
 * The module registry and built-in sync (004 task T039, research R6 and R7).
 */
import { describe, expect, it } from "vitest";

import { getPermissionSet } from "../../../src/server/authz/admin-sets.ts";
import { createCorePlatformAuthz } from "../../../src/server/authz/create-authz.ts";
import { defineModuleAuthorization } from "../../../src/server/authz/declarations.ts";
import { authzInternalsOf } from "../../../src/server/authz/internals.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";
import { migratedDatabase } from "../helpers.ts";
import { asUser, builtInRole, createTestAuthz, project, storeSet, worlds } from "./helpers.ts";

const extra = defineModuleAuthorization({
  id: "extra",
  version: "1.0.0",
  label: "Extra",
  resourceTypes: { Widget: { label: "Widget", description: "A widget." } },
  actions: {
    "extra:widget:read": { label: "View widgets", description: "View.", resourceType: "Widget", level: "read" },
  },
});

describe("module registry and built-ins", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);
  const registry = () =>
    database().query<{ module_id: string; version: string }>(
      "select module_id, version from core_platform.module_registry order by module_id",
    );

  it("syncs the registry and built-in rows on the first check", async () => {
    const setup = createTestAuthz(database());
    const { org, user, appA } = await world();
    expect(await registry()).toEqual([]);
    await asUser(setup.authz, user, org.id).check("demo:project:read", project("p", appA.id));
    expect((await registry()).map((row) => row.module_id)).toEqual(["demo", "platform"]);
    const [role] = await database().query("select name, builtin_key from core_platform.roles where id = $1", [
      builtInRole("demo:viewer"),
    ]);
    expect(role).toEqual({ name: "Demo Viewer", builtin_key: "demo:viewer" });
  });

  it("keeps other consoles' modules, and never lets an older version overwrite a newer one", async () => {
    const one = createTestAuthz(database(), { modules: [demoModule, extra] });
    await one.authz.syncBuiltIns();
    const two = createCorePlatformAuthz(one.auth, { modules: [demoModule] });
    await two.syncBuiltIns();
    expect((await registry()).map((row) => row.module_id)).toEqual(["demo", "extra", "platform"]);
    const newer = createCorePlatformAuthz(one.auth, { modules: [{ ...demoModule, version: "2.0.0" }] });
    await newer.syncBuiltIns();
    const older = createCorePlatformAuthz(one.auth, {
      modules: [{ ...demoModule, version: "1.5.0", label: "Old Demo" }],
    });
    await older.syncBuiltIns();
    expect((await registry()).find((row) => row.module_id === "demo")?.version).toBe("2.0.0");
    const [role] = await database().query("select name from core_platform.roles where id = $1", [
      builtInRole("demo:viewer"),
    ]);
    expect(role?.name).toBe("Demo Viewer");
  });

  it("keeps rules for a module this console doesn't have, with no effect, marked as not installed", async () => {
    const withExtra = createTestAuthz(database(), { modules: [demoModule, extra] });
    await withExtra.authz.syncBuiltIns();
    const { org, user, appA } = await world();
    // The module must be on in the App for its actions to apply there (feature 005's enablement gate).
    await database().query(`update core_platform.apps set enabled_modules = '["demo", "extra"]' where id = $1`, [
      appA.id,
    ]);
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    const stored = await storeSet(database, withExtra.authz, org.id, {
      name: "Widgets",
      rules: [
        {
          effect: "allow",
          module: "extra",
          resourceType: "Widget",
          actions: ["extra:widget:read"],
          scope: { kind: "assigned" },
          conditions: [],
        },
      ],
    });
    await assign({ org: org.id, role: stored.roleId as string, user: user.id });
    const widget = { type: "extra::Widget", id: "w1", appId: String(appA.id) };
    expect(await asUser(withExtra.authz, user, org.id).check("extra:widget:read", widget)).toBe(true);
    // A console without the module keeps the rules and marks them.
    const without = createCorePlatformAuthz(withExtra.auth, { modules: [demoModule] });
    const detail = await getPermissionSet(asUser(without, user, org.id), { id: stored.setId });
    expect(detail.markers).toEqual([{ ruleIndex: 0, reason: "Module not installed" }]);
    // And the rules work again where the module is installed.
    expect(await asUser(withExtra.authz, user, org.id).check("extra:widget:read", widget)).toBe(true);
    expect(authzInternalsOf(without).definition.modules.has("extra")).toBe(false);
  });

  it("writes nothing when syncBuiltIns runs again, and the first check after it doesn't sync again", async () => {
    const setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
    const before = await database().query(
      "select key, version from core_platform.authz_versions where key = 'builtins'",
    );
    await setup.authz.syncBuiltIns();
    const internals = authzInternalsOf(setup.authz);
    const synced = internals.synced;
    const { org, user, appA } = await world();
    await asUser(setup.authz, user, org.id).check("demo:project:read", project("p", appA.id));
    expect(internals.synced).toBe(synced);
    expect(
      await database().query("select key, version from core_platform.authz_versions where key = 'builtins'"),
    ).toEqual(before);
  });
});
