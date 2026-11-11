// @vitest-environment node
/** Deriving entitlements (feature 009 task T006, research R6). */
import { describe, expect, it } from "vitest";

import {
  deriveEntitlements,
  effectiveApps,
  effectiveSeats,
  type KeyInput,
} from "../../../src/server/license/derive.ts";
import type { VerifiedLicense } from "../../../src/server/license/verify.ts";

const DAY = 86_400_000;
const NOW = new Date("2027-01-01T00:00:00.000Z");
const days = (n: number) => new Date(NOW.getTime() + n * DAY);

function key(
  scope: "org" | "installation",
  endsInDays: number,
  modules: Record<string, { seats?: number; apps?: number }>,
  edition: "pro" | "enterprise" = "pro",
): KeyInput {
  const endsAt = days(endsInDays);
  const license = {
    endsAt,
    graceDays: 14,
    readOnlyDays: 30,
    readOnlyAt: new Date(endsAt.getTime() + 14 * DAY),
    lockedAt: new Date(endsAt.getTime() + 44 * DAY),
    modules,
    edition,
  } as VerifiedLicense;
  const locked = license.lockedAt.getTime() <= NOW.getTime();
  return { scope, result: locked ? { ok: false, reason: "ended", license } : { ok: true, license } };
}

const grant = (moduleId: string, endsInDays: number | null, limits = {}) => ({
  moduleId,
  limits,
  endsAt: endsInDays === null ? null : days(endsInDays),
  graceDays: null,
  readOnlyDays: null,
});

describe("deriveEntitlements", () => {
  it("is as usable as its most usable source, each boundary the latest among them (review of PR #9)", () => {
    // A key that lapsed yesterday with a year of read-only, and a grant active for another month.
    const key: KeyInput = {
      scope: "org",
      result: {
        ok: true,
        license: {
          endsAt: days(-1),
          graceDays: 0,
          readOnlyDays: 365,
          readOnlyAt: days(-1),
          lockedAt: days(364),
          modules: { reports: {} },
          edition: "pro",
        } as unknown as VerifiedLicense,
      },
    };
    const { modules, changesAt } = deriveEntitlements({ keys: [key], grants: [grant("reports", 30)], now: NOW });
    expect(modules.get("reports")).toMatchObject({ stage: "expiring", endsAt: days(30), lockedAt: days(364) });
    // The grant locks first, which may lower a merged limit: the snapshot is built again then.
    expect(changesAt).toEqual(days(30 + 44));
  });

  it("takes the dates of the source with the latest lockedAt", () => {
    const { modules } = deriveEntitlements({
      keys: [key("org", 10, { reports: {} }), key("installation", 100, { reports: {} })],
      grants: [grant("reports", 50)],
      now: NOW,
    });
    expect(modules.get("reports")?.endsAt).toEqual(days(100));
    expect(modules.get("reports")?.stage).toBe("active");
  });

  it("counts a null end as latest", () => {
    const { modules } = deriveEntitlements({
      keys: [key("org", 1000, { reports: {} })],
      grants: [grant("reports", null)],
      now: NOW,
    });
    expect(modules.get("reports")).toMatchObject({ endsAt: null, stage: "active", nextStageAt: null });
  });

  it("takes each limit's highest among unlocked sources, and a missing value is unlimited", () => {
    const { modules } = deriveEntitlements({
      keys: [key("org", 10, { reports: { seats: 5, apps: 1 } }), key("installation", -100, { reports: { seats: 99 } })],
      grants: [grant("reports", 20, { seats: 8, apps: 3 })],
      now: NOW,
    });
    expect(modules.get("reports")?.limits).toEqual({ seats: 8, apps: 3 });
    const unlimited = deriveEntitlements({
      keys: [key("org", 10, { reports: { seats: 5 } })],
      grants: [grant("reports", 20, { apps: 3 })],
      now: NOW,
    });
    expect(unlimited.modules.get("reports")?.limits).toEqual({});
  });

  it("lists every covering source", () => {
    const { modules } = deriveEntitlements({
      keys: [key("installation", 10, { reports: {} }), key("org", 10, { reports: {} })],
      grants: [grant("reports", 10)],
      now: NOW,
    });
    expect(modules.get("reports")?.sources).toEqual(["org-key", "installation-key", "subscription"]);
  });

  it("takes the highest edition among unlocked keys as the plan", () => {
    expect(
      deriveEntitlements({
        keys: [key("org", 10, { a: {} }), key("installation", 10, { b: {} }, "enterprise")],
        grants: [],
        now: NOW,
      }).plan,
    ).toBe("enterprise");
    expect(
      deriveEntitlements({
        keys: [key("org", -100, { a: {} }, "enterprise"), key("installation", 10, { b: {} })],
        grants: [],
        now: NOW,
      }).plan,
    ).toBe("pro");
    expect(deriveEntitlements({ keys: [], grants: [grant("a", null)], now: NOW }).plan).toBeNull();
  });

  it("reports an invalid key with its reason, and it contributes nothing", () => {
    const derived = deriveEntitlements({
      keys: [{ scope: "org", result: { ok: false, reason: "unknown-signer" } }],
      grants: [],
      now: NOW,
    });
    expect(derived.invalidKeys).toEqual([{ scope: "org", reason: "unknown-signer" }]);
    expect(derived.modules.size).toBe(0);
  });

  it("keeps an ended key as a locked source", () => {
    const { modules, invalidKeys } = deriveEntitlements({
      keys: [key("org", -100, { reports: {} })],
      grants: [],
      now: NOW,
    });
    expect(invalidKeys).toEqual([]);
    expect(modules.get("reports")?.stage).toBe("locked");
  });

  it("returns modules the console doesn't include, marked not installed", () => {
    const { modules } = deriveEntitlements({
      keys: [key("org", 10, { compliance: {}, reports: {} })],
      grants: [],
      installedModules: new Set(["reports"]),
      now: NOW,
    });
    expect(modules.get("compliance")?.installed).toBe(false);
    expect(modules.get("reports")?.installed).toBe(true);
  });
});

describe("effective seats and Apps", () => {
  it("keeps the earliest-assigned seats up to the limit", () => {
    const seats = [
      { userId: "c", assignedAt: days(3) },
      { userId: "a", assignedAt: days(1) },
      { userId: "b", assignedAt: days(2) },
    ];
    expect(effectiveSeats(seats, 2)).toEqual({ effective: ["a", "b"], over: ["c"] });
    expect(effectiveSeats(seats, undefined)).toEqual({ effective: ["a", "b", "c"], over: [] });
  });

  it("orders Apps by when the module was turned on", () => {
    const apps = [
      { appId: "x", enabledAt: days(5) },
      { appId: "y", enabledAt: days(1) },
    ];
    expect(effectiveApps(apps, 1)).toEqual({ effective: ["y"], over: ["x"] });
  });
});
