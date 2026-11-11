/**
 * The entitlement gate (feature 007, task T038, research R8): a paid module's actions are denied as not found unless
 * the org holds an unexpired entitlement, decided in feature 004's loader and audited like any decision.
 */
import { beforeAll, describe, expect, it } from "vitest";

import type { ResourceRef } from "../../../src/server/authz/declarations.ts";
import { authorizationFor } from "../../unit/console/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { asUser, builtInRole, createTestAuthz, type TestAuthz, worlds } from "./helpers.ts";

const reports = { ...authorizationFor("reports"), license: { required: true as const } };
const notes = authorizationFor("notes");
const item = (module: string, appId: unknown): ResourceRef => ({
  type: `${module}::Item`,
  id: "item-1",
  appId: String(appId),
});

describe("the entitlement gate", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestAuthz;

  beforeAll(async () => {
    setup = createTestAuthz(database(), { modules: [reports, notes] });
    await setup.authz.syncBuiltIns();
  });

  async function reader() {
    const { org, user, appA } = await world();
    await database().query("update core_platform.apps set enabled_modules = $2 where id = $1", [
      appA.id,
      JSON.stringify(["notes", "reports"]),
    ]);
    await assign({ org: org.id, role: builtInRole("reports:owner"), user: user.id });
    await assign({ org: org.id, role: builtInRole("notes:owner"), user: user.id });
    return { org, user, app: appA, access: () => asUser(setup.authz, user, org.id) };
  }

  const lastDecision = async (orgId: unknown, action: string) =>
    (
      await database().query<{ allowed: boolean; details: { error?: string } }>(
        `select decision = 'allow' as allowed, details from core_platform.audit_log
         where org_id = $1 and kind = 'authorization' and action = $2 order by at desc limit 1`,
        [orgId, action],
      )
    )[0];

  it("denies a paid module's action without an entitlement, audited with the reason", async () => {
    const { org, app, access } = await reader();
    expect(await access().check("reports:item:read", item("reports", app.id))).toBe(false);
    expect(await lastDecision(org.id, "reports:item:read")).toMatchObject({
      allowed: false,
      details: { error: "module-not-entitled", notFound: true },
    });
  });

  it("allows it with an unexpired entitlement, and denies it once the expiry passes without a new snapshot", async () => {
    const { org, app, access } = await reader();
    const row = await make.entitlement(org.id, { module_id: "reports", expires_at: new Date(Date.now() + 1500) });
    expect(await access().check("reports:item:read", item("reports", app.id))).toBe(true);
    await new Promise((done) => setTimeout(done, 1700));
    expect(await access().check("reports:item:read", item("reports", app.id))).toBe(false);
    expect(row.id).toBeTruthy();
  });

  it("reloads the org's snapshot when an entitlement changes", async () => {
    const { org, app, access } = await reader();
    expect(await access().check("reports:item:read", item("reports", app.id))).toBe(false);
    const row = await make.entitlement(org.id, { module_id: "reports" });
    expect(await access().check("reports:item:read", item("reports", app.id))).toBe(true);
    await database().query("delete from core_platform.entitlements where id = $1", [row.id]);
    expect(await access().check("reports:item:read", item("reports", app.id))).toBe(false);
  });

  it("leaves free modules and platform actions alone", async () => {
    const { org, user, app, access } = await reader();
    await assign({ org: org.id, role: builtInRole("platform:org-admin"), user: user.id });
    expect(await access().check("notes:item:read", item("notes", app.id))).toBe(true);
    expect(await access().check("platform:app:read", { type: "platform::App", id: String(app.id) })).toBe(true);
  });

  it("reports false in a capability map for the paid module's actions", async () => {
    const { app, access } = await reader();
    const capabilities = await access().capabilities(
      ["reports:item:read", "reports:item:write"],
      item("reports", app.id),
    );
    expect(capabilities.allowed).toEqual({ "reports:item:read": false, "reports:item:write": false });
  });
});
