// @vitest-environment node
/** License stages (feature 009 task T003, research R5): every boundary, at the instant before and at the instant. */
import { describe, expect, it } from "vitest";

import { licenseStage, termDates } from "../../../src/server/license/stage.ts";

const DAY = 86_400_000;
const E = new Date("2027-06-01T00:00:00.000Z");
const at = (ms: number) => new Date(E.getTime() + ms);

describe("licenseStage", () => {
  const terms = { endsAt: E };
  const cases: [string, number, string, Date | null][] = [
    ["active, just before warnings", -30 * DAY - 1, "active", at(-30 * DAY)],
    ["expiring, from 30 days before", -30 * DAY, "expiring", E],
    ["expiring, just before the end", -1, "expiring", E],
    ["grace, from the end", 0, "grace", at(14 * DAY)],
    ["grace, just before read-only", 14 * DAY - 1, "grace", at(14 * DAY)],
    ["read-only, from end + 14 days", 14 * DAY, "read-only", at(44 * DAY)],
    ["read-only, just before locked", 44 * DAY - 1, "read-only", at(44 * DAY)],
    ["locked, from end + 44 days", 44 * DAY, "locked", null],
  ];
  for (const [name, offset, stage, next] of cases) {
    it(name, () => {
      expect(licenseStage(terms, at(offset))).toEqual({ stage, nextStageAt: next });
    });
  }

  it("uses defaults of 14 and 30 days", () => {
    expect(termDates(terms)).toMatchObject({
      graceDays: 14,
      readOnlyDays: 30,
      readOnlyAt: at(14 * DAY),
      lockedAt: at(44 * DAY),
    });
  });

  it("skips a stage of length 0", () => {
    expect(licenseStage({ endsAt: E, graceDays: 0 }, E).stage).toBe("read-only");
    expect(licenseStage({ endsAt: E, graceDays: 0, readOnlyDays: 0 }, E).stage).toBe("locked");
    expect(licenseStage({ endsAt: E, graceDays: 3, readOnlyDays: 0 }, at(3 * DAY)).stage).toBe("locked");
  });

  it("allows 365 days", () => {
    expect(licenseStage({ endsAt: E, graceDays: 365 }, at(364 * DAY)).stage).toBe("grace");
    expect(licenseStage({ endsAt: E, graceDays: 365, readOnlyDays: 365 }, at(729 * DAY)).stage).toBe("read-only");
  });

  it("keeps a null end active forever", () => {
    expect(licenseStage({ endsAt: null }, new Date("2999-01-01"))).toEqual({ stage: "active", nextStageAt: null });
  });

  it("is not licensed without terms", () => {
    expect(licenseStage(null, E)).toEqual({ stage: "not-licensed", nextStageAt: null });
  });
});
