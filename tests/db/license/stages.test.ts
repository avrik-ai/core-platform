/**
 * License stages end to end in the platform (feature 009 task T043, research R5, FR-013 to FR-018): what each stage
 * allows, module settings while read-only, and that no stage, key change or renewal deletes or alters data.
 */
import { describe, expect, it } from "vitest";

import type { ResourceRef } from "../../../src/server/authz/declarations.ts";
import { getModuleSettings, saveModuleSettings } from "../../../src/server/directory/modules.ts";
import { addLicenseKey } from "../../../src/server/license/keys-store.ts";
import { factories } from "../factories.ts";
import { migratedDatabase, PLATFORM_TABLES } from "../helpers.ts";
import { code, DAY_MS, licenseWorld } from "./helpers.ts";

const item = (appId: unknown): ResourceRef => ({ type: "reports::Item", id: "item-1", appId: String(appId) });

describe("license stages", () => {
  const database = migratedDatabase();
  const world = licenseWorld(database);
  const make = factories(database);

  async function setupWithApp() {
    const w = world();
    const org = await w.org();
    const app = await make.app(org.org.id, { enabled_modules: ["notes", "reports"] });
    return { w, ...org, app };
  }

  const setGrant = (orgId: unknown, endsInDays: number, lengths: { grace?: number; readOnly?: number } = {}) =>
    database().query(
      `insert into core_platform.entitlements (id, org_id, module_id, expires_at, grace_days, read_only_days)
       values (gen_random_uuid(), $1, 'reports', $2, $3, $4)
       on conflict (org_id, module_id) do update set expires_at = excluded.expires_at,
         grace_days = excluded.grace_days, read_only_days = excluded.read_only_days`,
      [orgId, new Date(Date.now() + endsInDays * DAY_MS), lengths.grace ?? null, lengths.readOnly ?? null],
    );

  const lastError = async (orgId: unknown, action: string) =>
    (
      await database().query<{ details: { error?: string } }>(
        `select details from core_platform.audit_log where org_id = $1 and kind = 'authorization' and action = $2
         order by at desc limit 1`,
        [orgId, action],
      )
    )[0]?.details.error;

  it("allows everything until read-only, reading until locked, and nothing once locked", async () => {
    const { org, app, asOwner } = await setupWithApp();
    for (const [days, read, write] of [
      [100, true, true],
      [10, true, true],
      [-5, true, true],
      [-20, true, false],
      [-50, false, false],
    ] as const) {
      await setGrant(org.id, days);
      expect({ days, read: await asOwner().check("reports:item:read", item(app.id)) }).toEqual({ days, read });
      expect({ days, write: await asOwner().check("reports:item:write", item(app.id)) }).toEqual({ days, write });
    }
    expect(await lastError(org.id, "reports:item:write")).toBe("module-not-entitled");
    await setGrant(org.id, -20);
    await asOwner().check("reports:item:write", item(app.id));
    expect(await lastError(org.id, "reports:item:write")).toBe("module-read-only");
  });

  it("refuses saving a paid module's settings while it's read-only, and shows them not editable", async () => {
    const { org, app, asOwner } = await setupWithApp();
    await setGrant(org.id, -20);
    const settings = await getModuleSettings(asOwner(), { id: String(app.id), moduleId: "reports" });
    expect(settings.canEdit).toBe(false);
    expect(
      await code(
        saveModuleSettings(asOwner(), {
          id: String(app.id),
          moduleId: "reports",
          settings: { days: 3 },
          base: settings.base,
        }),
      ),
    ).toBe("module-read-only");
    await setGrant(org.id, 100);
    const renewed = await getModuleSettings(asOwner(), { id: String(app.id), moduleId: "reports" });
    expect(renewed.canEdit).toBe(true);
    expect(
      await code(
        saveModuleSettings(asOwner(), {
          id: String(app.id),
          moduleId: "reports",
          settings: { days: 3 },
          base: renewed.base,
        }),
      ),
    ).toBe("ok");
  });

  it("refuses saving a locked module's settings too (review of PR #9)", async () => {
    const { org, app, asOwner } = await setupWithApp();
    await setGrant(org.id, -50);
    const settings = await getModuleSettings(asOwner(), { id: String(app.id), moduleId: "reports" });
    expect(settings.canEdit).toBe(false);
    expect(
      await code(
        saveModuleSettings(asOwner(), {
          id: String(app.id),
          moduleId: "reports",
          settings: { days: 3 },
          base: settings.base,
        }),
      ),
    ).toBe("module-read-only");
  });

  it("goes from grace straight to locked with no read-only period", async () => {
    const { w, org, app, asOwner } = await setupWithApp();
    // A key with no grace and no read-only period is refused once it ends (FR-003): it's already locked.
    const ended = await w.keyFor(org.id, -1, { grace_days: 0, read_only_days: 0 });
    expect(await code(addLicenseKey(asOwner(), { key: ended }))).toBe("invalid:ended");
    await setGrant(org.id, -1, { grace: 0, readOnly: 0 });
    expect(await asOwner().check("reports:item:read", item(app.id))).toBe(false);
    await setGrant(org.id, 1, { grace: 0, readOnly: 0 });
    expect(await asOwner().check("reports:item:write", item(app.id))).toBe(true);
  });

  it("never deletes or alters data through every stage and a renewal (FR-018, SC-005)", async () => {
    const { w, org, app, asOwner } = await setupWithApp();
    await database().query("create schema if not exists testpaid");
    await database().query(
      "create table if not exists testpaid.reports (id serial primary key, org_id uuid, body text)",
    );
    await database().query(
      "insert into testpaid.reports (org_id, body) select $1, 'report ' || n from generate_series(1, 25) n",
      [org.id],
    );
    const snapshot = async () => ({
      module: await database().query("select * from testpaid.reports where org_id = $1 order by id", [org.id]),
      platform: await Promise.all(
        PLATFORM_TABLES.filter((table) => !["audit_log", "authz_versions", "license_notices"].includes(table)).map(
          async (table) => [
            table,
            (await database().query(`select count(*)::int as n from core_platform.${table}`))[0]?.n,
          ],
        ),
      ),
      app: (
        await database().query("select enabled_modules, module_config from core_platform.apps where id = $1", [app.id])
      )[0],
    });
    await setGrant(org.id, 100);
    const before = await snapshot();
    for (const days of [10, -5, -20, -50]) {
      await setGrant(org.id, days);
      await asOwner().check("reports:item:read", item(app.id));
      expect(await snapshot()).toEqual(before);
    }
    // Renewing restores full use, with everything still there.
    await setGrant(org.id, 365);
    expect(await asOwner().check("reports:item:write", item(app.id))).toBe(true);
    expect(await snapshot()).toEqual(before);
    // A renewed key works the same way, alongside the locked grant.
    await setGrant(org.id, -50);
    await addLicenseKey(asOwner(), { key: await w.keyFor(org.id, 365) });
    expect(await asOwner().check("reports:item:write", item(app.id))).toBe(true);
    expect((await snapshot()).module).toEqual(before.module);
  });
});
