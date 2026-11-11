/** Billing grants (feature 009 task T057, research R11, FR-009 to FR-011). */
import { describe, expect, it } from "vitest";

import { addLicenseKey, licenseView, removeLicenseKey } from "../../../src/server/license/keys-store.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditActions, code, DAY_MS, licenseWorld } from "./helpers.ts";

describe("billing grants", () => {
  const database = migratedDatabase();
  const world = licenseWorld(database);
  const stageOf = async (access: Parameters<typeof licenseView>[0], moduleId = "reports") =>
    (await licenseView(access)).modules.find((module) => module.moduleId === moduleId);

  it("grants, repeats without a change, changes with before and after, and revokes", async () => {
    const w = world();
    const { org, asOwner } = await w.org();
    const licensing = w.setup.cp.licensing;
    const endsAt = new Date(Date.now() + 365 * DAY_MS);
    const grant = { orgId: String(org.id), moduleId: "reports", limits: { seats: 5 }, endsAt };
    await licensing.grant(grant);
    await licensing.grant(grant);
    expect(await database().query("select 1 from core_platform.entitlements where org_id = $1", [org.id])).toHaveLength(
      1,
    );
    await licensing.grant({ ...grant, limits: { seats: 8 } });
    expect(await stageOf(asOwner())).toMatchObject({ stage: "active", sources: ["subscription"] });
    await licensing.revoke({ orgId: String(org.id), moduleId: "reports" });
    await licensing.revoke({ orgId: String(org.id), moduleId: "reports" });
    expect((await stageOf(asOwner()))?.stage).toBe("not-licensed");
    const audit = await auditActions(database, org.id, "entitlement.");
    expect(audit.map((row) => [row.action, row.actor_type])).toEqual([
      ["entitlement.granted", "system"],
      ["entitlement.changed", "system"],
      ["entitlement.revoked", "system"],
    ]);
    expect(audit[1]?.details).toMatchObject({ limits: { seats: 8 }, before: { limits: { seats: 5 } } });
  });

  it("refuses unknown modules, bad limits, lengths out of range and past end dates", async () => {
    const w = world();
    const { org } = await w.org();
    const grant = (input: Record<string, unknown>) =>
      code(w.setup.cp.licensing.grant({ orgId: String(org.id), moduleId: "reports", ...input } as never));
    expect(await grant({ moduleId: "nothing" })).toBe("invalid");
    expect(await grant({ limits: { seats: 0 } })).toBe("invalid");
    expect(await grant({ limits: { apps: 1.5 } })).toBe("invalid");
    expect(await grant({ limits: { users: 3 } })).toBe("invalid");
    expect(await grant({ graceDays: 366 })).toBe("invalid");
    expect(await grant({ readOnlyDays: -1 })).toBe("invalid");
    expect(await grant({ endsAt: new Date(Date.now() - DAY_MS) })).toBe("invalid");
    expect(await grant({ graceDays: 0, readOnlyDays: 365 })).toBe("ok");
  });

  it("keeps keys and grants independent (FR-011), and either keeps the module usable", async () => {
    const w = world();
    const { org, asOwner } = await w.org();
    await w.setup.cp.licensing.grant({ orgId: String(org.id), moduleId: "reports" });
    await addLicenseKey(asOwner(), { key: await w.keyFor(org.id) });
    expect((await stageOf(asOwner()))?.sources).toEqual(["org-key", "subscription"]);
    await removeLicenseKey(asOwner());
    expect(await stageOf(asOwner())).toMatchObject({ stage: "active", sources: ["subscription"] });
    await addLicenseKey(asOwner(), { key: await w.keyFor(org.id) });
    await w.setup.cp.licensing.revoke({ orgId: String(org.id), moduleId: "reports" });
    expect(await stageOf(asOwner())).toMatchObject({ stage: "active", sources: ["org-key"] });
  });

  it("lists grants by org", async () => {
    const w = world();
    const a = await w.org();
    const b = await w.org();
    await w.setup.cp.licensing.grant({ orgId: String(a.org.id), moduleId: "reports" });
    await w.setup.cp.licensing.grant({ orgId: String(b.org.id), moduleId: "compliance", limits: { apps: 2 } });
    expect(
      (await w.setup.cp.licensing.list({ orgId: String(b.org.id) })).map((grant) => [grant.moduleId, grant.limits]),
    ).toEqual([["compliance", { apps: 2 }]]);
    expect((await w.setup.cp.licensing.list()).length).toBeGreaterThanOrEqual(2);
    expect(await w.setup.cp.licensing.installationId()).toBe(await w.installationId());
  });
});
