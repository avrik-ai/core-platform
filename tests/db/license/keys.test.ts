/** License keys on License and modules (feature 009 task T027, contracts/http.md, contracts/license-key.md). */
import { describe, expect, it } from "vitest";

import { addLicenseKey, licenseView, removeLicenseKey } from "../../../src/server/license/keys-store.ts";
import { claims, tamper } from "../../support/license-signer.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditActions, code, DAY_MS, licenseWorld } from "./helpers.ts";

describe("license keys", () => {
  const database = migratedDatabase();
  const world = licenseWorld(database);
  const make = factories(database);
  const keys = async (orgId: unknown) =>
    database().query("select * from core_platform.licenses where org_id = $1", [orgId]);

  it("refuses each reason with invalid and the reason, and changes nothing", async () => {
    const w = world();
    const { org, asOwner } = await w.org();
    const s = (ms: number) => Math.floor(ms / 1000);
    const now = Date.now();
    const refused: [string, string][] = [
      ["not a key", "malformed"],
      [await w.signer.sign(claims({ scope: { org: String(org.id) }, modules: {} })), "malformed"],
      [tamper(await w.keyFor(org.id)), "invalid-signature"],
      [await w.keyFor("6f1c2d8e-4b7a-4c1e-9d0f-2a3b4c5d6e7f"), "wrong-scope"],
      [await w.keyFor(null), "wrong-scope"],
      [await w.keyFor(org.id, 30, { nbf: s(now + DAY_MS), iat: s(now) }), "not-yet-valid"],
      [await w.keyFor(org.id, -50), "ended"],
    ];
    for (const [key, reason] of refused) {
      expect(await code(addLicenseKey(asOwner(), { key }))).toBe(`invalid:${reason}`);
    }
    expect(await keys(org.id)).toEqual([]);
    expect(await auditActions(database, org.id, "license.")).toEqual([]);
  });

  it("refuses a key from an unknown signer", async () => {
    const w = world();
    const { org, asOwner } = await w.org();
    const { createTestSigner } = await import("../../support/license-signer.ts");
    const stranger = await createTestSigner();
    const key = await stranger.sign(claims({ scope: { org: String(org.id) } }));
    expect(await code(addLicenseKey(asOwner(), { key }))).toBe("invalid:unknown-signer");
  });

  it("accepts a key signed with the product's key, from createConsole's licensing.publicKeys", async () => {
    const w = world();
    const { org, asOwner } = await w.org();
    const now = Math.floor(Date.now() / 1000);
    const key = await w.product.sign(claims({ scope: { org: String(org.id) }, nbf: now - 60, exp: now + 86_400 }));
    await addLicenseKey(asOwner(), { key });
    expect(await keys(org.id)).toHaveLength(1);
    await removeLicenseKey(asOwner());
  });

  it("adds, replaces and removes the org's key, audited without the key text", async () => {
    const w = world();
    const { org, asOwner } = await w.org();
    const first = await w.keyFor(org.id, 100);
    const view = await addLicenseKey(asOwner(), { key: first });
    expect(view.keys).toMatchObject([{ scope: "org", customer: "Example Corp", test: true, invalid: null }]);
    expect(view.modules.find((module) => module.moduleId === "reports")).toMatchObject({
      stage: "active",
      sources: ["org-key"],
      installed: true,
      label: "Reports",
    });
    const second = await w.keyFor(org.id, 200);
    await addLicenseKey(asOwner(), { key: second });
    expect((await keys(org.id)).map((row) => row.key)).toEqual([second]);
    await removeLicenseKey(asOwner());
    expect(await keys(org.id)).toEqual([]);
    const audit = await auditActions(database, org.id, "license.");
    expect(audit.map((row) => row.action)).toEqual(["license.added", "license.replaced", "license.removed"]);
    const text = JSON.stringify(audit);
    expect(text).not.toContain(first);
    expect(text).not.toContain(second);
    expect(text).not.toContain(first.split(".")[2]);
    expect(await code(removeLicenseKey(asOwner()))).toBe("not-found");
  });

  it("removes only the org's key, never a grant or the installation key", async () => {
    const w = world();
    const { org, asOwner } = await w.org();
    await make.entitlement(org.id, { module_id: "compliance" });
    await make.insert("licenses", {
      id: "0190d1a0-0000-7000-8000-000000000001",
      org_id: null,
      key: await w.keyFor(null),
      license_id: "lic_inst",
      customer: "Example Corp",
      edition: "pro",
      starts_at: new Date(),
      ends_at: new Date(Date.now() + 365 * DAY_MS),
      claims: {},
    });
    try {
      await addLicenseKey(asOwner(), { key: await w.keyFor(org.id) });
      await removeLicenseKey(asOwner());
      expect(
        await database().query("select 1 from core_platform.entitlements where org_id = $1", [org.id]),
      ).toHaveLength(1);
      expect(await database().query("select 1 from core_platform.licenses where org_id is null")).toHaveLength(1);
      const view = await licenseView(asOwner());
      expect(view.keys.map((key) => key.scope)).toEqual(["installation"]);
      expect(view.modules.find((module) => module.moduleId === "compliance")?.sources).toEqual(["subscription"]);
      expect(view.modules.find((module) => module.moduleId === "reports")?.sources).toEqual(["installation-key"]);
    } finally {
      await database().query("delete from core_platform.licenses where org_id is null");
    }
  });

  it("shows the ids, the plan, and each module's stage and dates", async () => {
    const w = world();
    const { org, asOwner } = await w.org();
    await addLicenseKey(asOwner(), { key: await w.keyFor(org.id, 10, { edition: "pro" }) });
    const view = await licenseView(asOwner());
    expect(view).toMatchObject({
      orgId: org.id,
      installationId: await w.installationId(),
      plan: "pro",
      canAddKeys: true,
    });
    const reports = view.modules.find((module) => module.moduleId === "reports");
    expect(reports).toMatchObject({ stage: "expiring" });
    expect(reports?.endsAt).toBe(reports?.nextStageAt);
    expect(view.modules.find((module) => module.moduleId === "compliance")).toMatchObject({
      stage: "not-licensed",
      sources: [],
    });
  });

  it("shows a key that no longer verifies as invalid, with its reason, and doesn't count it", async () => {
    const w = world();
    const { org, asOwner } = await w.org();
    await addLicenseKey(asOwner(), { key: await w.keyFor(org.id) });
    const saved = process.env.CORE_PLATFORM_LICENSE_TEST_KEYS;
    delete process.env.CORE_PLATFORM_LICENSE_TEST_KEYS;
    try {
      const view = await licenseView(asOwner());
      expect(view.keys[0]?.invalid).toEqual({ reason: "unknown-signer" });
      expect(view.modules.find((module) => module.moduleId === "reports")?.stage).toBe("not-licensed");
    } finally {
      process.env.CORE_PLATFORM_LICENSE_TEST_KEYS = saved;
    }
  });

  it("lets an Org Admin manage the license (feature 013, FR-019)", async () => {
    const w = world();
    const { org, asAdmin } = await w.org();
    expect(await code(licenseView(asAdmin()))).toBe("ok");
    expect(await code(addLicenseKey(asAdmin(), { key: await w.keyFor(org.id) }))).toBe("ok");
    expect(await code(removeLicenseKey(asAdmin()))).toBe("ok");
  });

  it("is not found for a Security Admin, who lacks platform:license:manage", async () => {
    const w = world();
    const { org, asSecurityAdmin } = await w.org();
    expect(await code(licenseView(asSecurityAdmin()))).toBe("not-found");
    expect(await code(addLicenseKey(asSecurityAdmin(), { key: await w.keyFor(org.id) }))).toBe("not-found");
    expect(await code(removeLicenseKey(asSecurityAdmin()))).toBe("not-found");
  });

  it("keeps the org's key while the org is removed, and after it's restored", async () => {
    const w = world();
    const { org, asOwner } = await w.org();
    await addLicenseKey(asOwner(), { key: await w.keyFor(org.id) });
    await database().query(
      "update core_platform.orgs set removed_at = now(), restorable_until = now() + interval '30 days' where id = $1",
      [org.id],
    );
    expect(await keys(org.id)).toHaveLength(1);
    await database().query("update core_platform.orgs set removed_at = null, restorable_until = null where id = $1", [
      org.id,
    ]);
    expect((await licenseView(asOwner())).keys).toHaveLength(1);
  });
});

describe("license keys on a hosted install", () => {
  const database = migratedDatabase();
  const world = licenseWorld(database, { keys: false });

  it("refuses adding and removing keys with keys-disabled, and says so in the view", async () => {
    const w = world();
    const { org, asOwner } = await w.org();
    expect(await code(addLicenseKey(asOwner(), { key: await w.keyFor(org.id) }))).toBe("keys-disabled");
    expect(await code(removeLicenseKey(asOwner()))).toBe("keys-disabled");
    expect((await licenseView(asOwner())).canAddKeys).toBe(false);
  });
});
