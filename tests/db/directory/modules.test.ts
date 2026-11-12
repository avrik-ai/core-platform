/**
 * Modules in Apps (005 task T046; FR-017 to FR-020): states, entitlement, the enablement gate on the next request and
 * in the backend bundle, settings validation per field, stale saves, visibility, and modules no longer provided.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import { authzInternalsOf } from "../../../src/server/authz/internals.ts";
import { loadBundle, readVersions } from "../../../src/server/authz/snapshot.ts";
import {
  getModuleSettings,
  listAppModules,
  saveModuleSettings,
  setModuleEnabled,
} from "../../../src/server/directory/modules.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  accessFor,
  auditActions,
  builtInRole,
  createTestDirectory,
  project,
  type TestDirectory,
  worlds,
} from "./helpers.ts";

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof CorePlatformAdminError) return error.code;
    throw error;
  }
};

describe("modules in Apps", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestDirectory;

  beforeAll(async () => {
    setup = createTestDirectory(database());
    await setup.authz.syncBuiltIns();
  });

  async function setupOrg() {
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    return { org, owner: accessFor(setup, user, org.id), appA: String(appA.id) };
  }

  it("lists every provided module with entitlement and enablement", async () => {
    const { owner, appA } = await setupOrg();
    const states = await listAppModules(owner, { id: appA });
    expect(states.map((state) => [state.moduleId, state.entitled, state.enabled, state.hasSettings])).toEqual([
      ["demo", true, true, true],
      ["paid", false, false, false],
    ]);
  });

  it("turns a paid module on only with an unexpired entitlement", async () => {
    const { org, owner, appA } = await setupOrg();
    expect(await code(setModuleEnabled(owner, { id: appA, moduleId: "paid", enabled: true }))).toBe("invalid");
    // Feature 009: no grace and no read-only period, so the entitlement is locked as soon as it ends.
    await make.entitlement(org.id, {
      module_id: "paid",
      expires_at: new Date(Date.now() - 1000),
      grace_days: 0,
      read_only_days: 0,
    });
    expect(await code(setModuleEnabled(owner, { id: appA, moduleId: "paid", enabled: true }))).toBe("invalid");
    await database().query("update core_platform.entitlements set expires_at = null where org_id = $1", [org.id]);
    expect((await setModuleEnabled(owner, { id: appA, moduleId: "paid", enabled: true })).enabled).toBe(true);
  });

  it("keeps both of two changes made at once to an App's modules (code review P1 #12)", async () => {
    const { org, owner, appA } = await setupOrg();
    await make.entitlement(org.id, { module_id: "paid", expires_at: null });
    const enabled = async () =>
      (
        await database().query<{ enabled_modules: string[] }>(
          "select enabled_modules from core_platform.apps where id = $1",
          [appA],
        )
      )[0]?.enabled_modules;
    for (let round = 0; round < 5; round++) {
      const on = round % 2 === 0;
      await Promise.all([
        setModuleEnabled(owner, { id: appA, moduleId: "demo", enabled: !on }),
        setModuleEnabled(owner, { id: appA, moduleId: "paid", enabled: on }),
      ]);
      expect(await enabled()).toEqual(on ? ["paid"] : ["demo"]);
    }
  });

  it("turning a module off makes its resources not found next, in checks and the bundle, and keeps its settings", async () => {
    const { org, owner, appA } = await setupOrg();
    const viewer = await make.user();
    await make.orgMember(org.id, viewer.id);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: viewer.id, app: appA });
    const access = accessFor(setup, viewer, org.id);
    const settings = await getModuleSettings(owner, { id: appA, moduleId: "demo" });
    await saveModuleSettings(owner, {
      id: appA,
      moduleId: "demo",
      settings: { defaultEnvironment: "production", maxProjects: 7 },
      base: settings.base,
    });
    expect(await access.check("demo:project:read", project("p1", appA))).toBe(true);
    await setModuleEnabled(owner, { id: appA, moduleId: "demo", enabled: false });
    expect(await access.check("demo:project:read", project("p1", appA))).toBe(false);
    expect(await access.filter("demo:project:read", [project("p1", appA)], (item) => item)).toEqual([]);
    const db = authzInternalsOf(setup.authz).db;
    const bundle = await loadBundle(
      db,
      authzInternalsOf(setup.authz).definition,
      String(org.id),
      await readVersions(db, String(org.id)),
    );
    expect(bundle.appModules[appA]).toEqual([]);
    await setModuleEnabled(owner, { id: appA, moduleId: "demo", enabled: true });
    expect(await access.check("demo:project:read", project("p1", appA))).toBe(true);
    expect((await getModuleSettings(owner, { id: appA, moduleId: "demo" })).values).toEqual({
      defaultEnvironment: "production",
      maxProjects: 7,
    });
    expect(await auditActions(database, org.id)).toEqual(
      expect.arrayContaining([
        "platform:app:module-disabled",
        "platform:app:module-enabled",
        "platform:app:module-settings-changed",
      ]),
    );
  });

  it("refuses invalid settings with a message per field, saving nothing", async () => {
    const { owner, appA } = await setupOrg();
    const before = await getModuleSettings(owner, { id: appA, moduleId: "demo" });
    try {
      await saveModuleSettings(owner, {
        id: appA,
        moduleId: "demo",
        settings: { defaultEnvironment: "moon", maxProjects: 5000 },
        base: before.base,
      });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CorePlatformAdminError);
      const fields = (error as CorePlatformAdminError).detail?.fields?.map((field) => field.path).sort();
      expect(fields).toEqual(["defaultEnvironment", "maxProjects"]);
    }
    expect((await getModuleSettings(owner, { id: appA, moduleId: "demo" })).values).toEqual(before.values);
  });

  it("records which fields changed, not their values", async () => {
    const { org, owner, appA } = await setupOrg();
    const before = await getModuleSettings(owner, { id: appA, moduleId: "demo" });
    await saveModuleSettings(owner, {
      id: appA,
      moduleId: "demo",
      settings: { ...before.values, notes: "secret token abc" },
      base: before.base,
    });
    const [row] = await database().query(
      "select details from core_platform.audit_log where org_id = $1 and action = 'platform:app:module-settings-changed'",
      [org.id],
    );
    expect(row?.details).toEqual({ module: "demo", changed: ["notes"] });
  });

  it("refuses a stale save, but another module's save doesn't make it stale", async () => {
    const { org, owner, appA } = await setupOrg();
    const before = await getModuleSettings(owner, { id: appA, moduleId: "demo" });
    await make.entitlement(org.id, { module_id: "paid" });
    await setModuleEnabled(owner, { id: appA, moduleId: "paid", enabled: true });
    const saved = await saveModuleSettings(owner, {
      id: appA,
      moduleId: "demo",
      settings: { defaultEnvironment: "sandbox", maxProjects: 9 },
      base: before.base,
    });
    expect(
      await code(
        saveModuleSettings(owner, {
          id: appA,
          moduleId: "demo",
          settings: { defaultEnvironment: "sandbox", maxProjects: 3 },
          base: before.base,
        }),
      ),
    ).toBe("stale");
    expect(saved.base).not.toBe(before.base);
  });

  it("hides the settings tab from readers when the module says managers only", async () => {
    const { org, appA } = await setupOrg();
    const reader = await make.user();
    await make.orgMember(org.id, reader.id);
    await assign({ org: org.id, role: builtInRole("platform:auditor"), user: reader.id });
    expect(await code(getModuleSettings(accessFor(setup, reader, org.id), { id: appA, moduleId: "demo" }))).toBe(
      "not-found",
    );
  });

  it("shows a module the console no longer provides as unavailable, keeping its settings", async () => {
    const { owner, appA } = await setupOrg();
    await database().query(
      `update core_platform.apps set enabled_modules = '["demo", "retired"]',
         module_config = module_config || '{"retired": {"x": 1}}' where id = $1`,
      [appA],
    );
    const states = await listAppModules(owner, { id: appA });
    expect(states.find((state) => state.moduleId === "retired")).toMatchObject({ available: false, enabled: true });
    const [row] = await database().query("select module_config from core_platform.apps where id = $1", [appA]);
    expect((row?.module_config as Record<string, unknown> | undefined)?.retired).toEqual({ x: 1 });
  });

  it("is not found without permission to manage the App", async () => {
    const { org, appA } = await setupOrg();
    const plain = await make.user();
    await make.orgMember(org.id, plain.id);
    const access = accessFor(setup, plain, org.id);
    expect(await code(setModuleEnabled(access, { id: appA, moduleId: "demo", enabled: false }))).toBe("not-found");
    expect(await code(listAppModules(access, { id: appA }))).toBe("not-found");
  });
});
