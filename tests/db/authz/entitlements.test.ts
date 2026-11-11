/**
 * The entitlement gate (feature 007, task T038, research R8): a paid module's actions are denied as not found unless
 * the org holds an unexpired entitlement, decided in feature 004's loader and audited like any decision.
 *
 * Feature 009 (task T017, contracts/authz-bundle.md): read-only, seats and App limits, each audited with its reason,
 * and the bundle built from license keys, the installation key and grants.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { snapshotFor } from "../../../src/server/authz/access.ts";
import { createCorePlatformAuthz } from "../../../src/server/authz/create-authz.ts";
import type { ResourceRef } from "../../../src/server/authz/declarations.ts";
import { claims, createTestSigner, type TestSigner } from "../../support/license-signer.ts";
import { authorizationFor } from "../../unit/console/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { asUser, builtInRole, createTestAuthz, internals, type TestAuthz, worlds } from "./helpers.ts";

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
    // No grace and no read-only period: the module locks at its end date (feature 009 adds them by default).
    const row = await make.entitlement(org.id, {
      module_id: "reports",
      expires_at: new Date(Date.now() + 1500),
      grace_days: 0,
      read_only_days: 0,
    });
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

  describe("licensing (feature 009)", () => {
    let signer: TestSigner;
    const DAY = 86_400_000;
    const saved = process.env.CORE_PLATFORM_LICENSE_TEST_KEYS;
    beforeAll(async () => {
      signer = await createTestSigner();
      process.env.CORE_PLATFORM_LICENSE_TEST_KEYS = JSON.stringify(signer.publicJwks);
    });
    afterAll(() => {
      if (saved === undefined) delete process.env.CORE_PLATFORM_LICENSE_TEST_KEYS;
      else process.env.CORE_PLATFORM_LICENSE_TEST_KEYS = saved;
    });

    const addKey = async (orgId: unknown, modules: Record<string, object>, exp = Date.now() + 365 * DAY) => {
      const seconds = (ms: number) => Math.floor(ms / 1000);
      const scope = orgId === null ? { installation: await installationId() } : { org: String(orgId) };
      const key = await signer.sign(
        claims({ scope, modules, nbf: seconds(Date.now() - DAY), iat: seconds(Date.now() - DAY), exp: seconds(exp) }),
      );
      await make.insert("licenses", {
        id: newId(),
        org_id: orgId,
        key,
        license_id: "lic_test",
        customer: "Example Corp",
        edition: "pro",
        starts_at: new Date(),
        ends_at: new Date(exp),
        claims: {},
      });
      return key;
    };
    const installationId = async () =>
      String((await database().query("select id from core_platform.installation"))[0]?.id);

    it("refuses write actions from the read-only start, without a version bump, and audits the reason", async () => {
      const { org, app, access } = await reader();
      await make.entitlement(org.id, {
        module_id: "reports",
        expires_at: new Date(Date.now() + 1500),
        grace_days: 0,
        read_only_days: 30,
      });
      expect(await access().check("reports:item:write", item("reports", app.id))).toBe(true);
      const loads = internals(setup.authz).cache.loads;
      await new Promise((done) => setTimeout(done, 1700));
      expect(await access().check("reports:item:read", item("reports", app.id))).toBe(true);
      expect(await access().check("reports:item:write", item("reports", app.id))).toBe(false);
      expect(internals(setup.authz).cache.loads).toBe(loads);
      expect(await lastDecision(org.id, "reports:item:write")).toMatchObject({
        allowed: false,
        details: { error: "module-read-only", notFound: true },
      });
    });

    it("refuses a user without a seat and audits it; a seat reloads the snapshot", async () => {
      const { org, user, app, access } = await reader();
      await addKey(org.id, { reports: { seats: 1 } });
      expect(await access().check("reports:item:read", item("reports", app.id))).toBe(false);
      expect(await lastDecision(org.id, "reports:item:read")).toMatchObject({
        details: { error: "module-no-seat", notFound: true },
      });
      await make.insert("module_seats", { org_id: org.id, module_id: "reports", user_id: user.id });
      expect(await access().check("reports:item:read", item("reports", app.id))).toBe(true);
    });

    it("refuses an App over a lowered App limit and audits it", async () => {
      const { org, user, app, access } = await reader();
      const later = await make.app(org.id, { name: "Later", enabled_modules: ["notes", "reports"] });
      await database().query(
        "update core_platform.apps set modules_enabled_at = jsonb_build_object('reports', '2020-01-01T00:00:00.000Z') where id = $1",
        [app.id],
      );
      await addKey(org.id, { reports: { apps: 1 } });
      expect(await access().check("reports:item:read", item("reports", app.id))).toBe(true);
      expect(await access().check("reports:item:read", item("reports", later.id))).toBe(false);
      expect(await lastDecision(org.id, "reports:item:read")).toMatchObject({
        details: { error: "module-over-limit", notFound: true },
      });
      expect(user.id).toBeTruthy();
    });

    it("reloads the snapshot when an org key or the installation key is added or removed", async () => {
      const { org, app, access } = await reader();
      expect(await access().check("reports:item:read", item("reports", app.id))).toBe(false);
      await addKey(org.id, { reports: {} });
      expect(await access().check("reports:item:read", item("reports", app.id))).toBe(true);
      await database().query("delete from core_platform.licenses where org_id = $1", [org.id]);
      expect(await access().check("reports:item:read", item("reports", app.id))).toBe(false);
      await addKey(null, { reports: {} });
      try {
        expect(await access().check("reports:item:read", item("reports", app.id))).toBe(true);
      } finally {
        await database().query("delete from core_platform.licenses where org_id is null");
      }
      expect(await access().check("reports:item:read", item("reports", app.id))).toBe(false);
    });

    it("stops counting a test-signed key once the process no longer accepts test keys", async () => {
      const { org, user, app } = await reader();
      await addKey(org.id, { reports: {} });
      const fresh = () => {
        const authz = createCorePlatformAuthz(setup.auth, { modules: [reports, notes] });
        return asUser(authz, user, org.id).check("reports:item:read", item("reports", app.id));
      };
      expect(await fresh()).toBe(true);
      const keys = process.env.CORE_PLATFORM_LICENSE_TEST_KEYS;
      const environment = process.env.NODE_ENV;
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      try {
        expect(await fresh()).toBe(false);
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = environment;
        process.env.CORE_PLATFORM_LICENSE_TEST_KEYS = keys;
      }
    });

    it("applies a lower merged limit once a source locks, without a version bump (review of PR #9)", async () => {
      const { org, user, app, access } = await reader();
      const other = await make.user();
      await make.orgMember(org.id, other.id);
      await assign({ org: org.id, role: builtInRole("reports:owner"), user: other.id });
      // A key with 2 seats that locks in 1.5 s, and a grant with 1 seat and no end.
      await addKey(org.id, { reports: { seats: 2 } }, Date.now() + 1500);
      await database().query("update core_platform.licenses set key = $2 where org_id = $1", [
        org.id,
        await signer.sign(
          claims({
            scope: { org: String(org.id) },
            modules: { reports: { seats: 2 } },
            nbf: Math.floor((Date.now() - DAY) / 1000),
            iat: Math.floor((Date.now() - DAY) / 1000),
            exp: Math.floor((Date.now() + 1500) / 1000),
            grace_days: 0,
            read_only_days: 0,
          }),
        ),
      ]);
      await make.entitlement(org.id, { module_id: "reports", limits: { seats: 1 } });
      await make.insert("module_seats", {
        org_id: org.id,
        module_id: "reports",
        user_id: user.id,
        assigned_at: new Date(Date.now() - 60_000),
      });
      await make.insert("module_seats", { org_id: org.id, module_id: "reports", user_id: other.id });
      const asOther = () => asUser(setup.authz, other, org.id);
      expect(await access().check("reports:item:read", item("reports", app.id))).toBe(true);
      expect(await asOther().check("reports:item:read", item("reports", app.id))).toBe(true);
      await new Promise((done) => setTimeout(done, 2000));
      expect(await access().check("reports:item:read", item("reports", app.id))).toBe(true);
      expect(await asOther().check("reports:item:read", item("reports", app.id))).toBe(false);
    });

    it("puts the read-only start in the bundle's entitlements, and the terms in licensing", async () => {
      const { org } = await reader();
      const ends = new Date("2030-01-01T00:00:00.000Z");
      await make.entitlement(org.id, { module_id: "reports", expires_at: ends, grace_days: 3, read_only_days: 4 });
      const snapshot = await snapshotFor(internals(setup.authz), String(org.id));
      expect(snapshot.bundle.entitlements?.reports).toBe("2030-01-04T00:00:00.000Z");
      expect(snapshot.bundle.licensing?.reports).toEqual({
        endsAt: "2030-01-01T00:00:00.000Z",
        readOnlyAt: "2030-01-04T00:00:00.000Z",
        lockedAt: "2030-01-08T00:00:00.000Z",
      });
    });
  });
});
