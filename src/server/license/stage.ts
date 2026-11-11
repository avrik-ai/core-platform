/**
 * License stages (feature 009, research R5): active, expiring, grace, read-only and locked, computed from the dates at
 * decision time. Nothing waits for a scheduled run, so a stage takes effect the moment it begins (FR-014).
 */
import "server-only";

export const DEFAULT_GRACE_DAYS = 14;
export const DEFAULT_READ_ONLY_DAYS = 30;
/** Warnings start this many days before the end date (FR-013). */
export const WARNING_DAYS = 30;
export const MAX_STAGE_DAYS = 365;

const DAY_MS = 86_400_000;

export type LicenseStage = "not-licensed" | "active" | "expiring" | "grace" | "read-only" | "locked";

/** A source's dates. A null `endsAt` never ends. Null lengths take the defaults. */
export type LicenseTerms = {
  endsAt: Date | null;
  graceDays?: number | null | undefined;
  readOnlyDays?: number | null | undefined;
};

export type TermDates = {
  endsAt: Date | null;
  readOnlyAt: Date | null;
  lockedAt: Date | null;
  graceDays: number;
  readOnlyDays: number;
};

export function termDates(terms: LicenseTerms): TermDates {
  const graceDays = terms.graceDays ?? DEFAULT_GRACE_DAYS;
  const readOnlyDays = terms.readOnlyDays ?? DEFAULT_READ_ONLY_DAYS;
  if (!terms.endsAt) return { endsAt: null, readOnlyAt: null, lockedAt: null, graceDays, readOnlyDays };
  const readOnlyAt = new Date(terms.endsAt.getTime() + graceDays * DAY_MS);
  return {
    endsAt: terms.endsAt,
    readOnlyAt,
    lockedAt: new Date(readOnlyAt.getTime() + readOnlyDays * DAY_MS),
    graceDays,
    readOnlyDays,
  };
}

/** The stage at `now`, and when the next one starts (null when none follows). Null terms are not licensed. */
export function licenseStage(
  terms: LicenseTerms | null,
  now: Date = new Date(),
): { stage: LicenseStage; nextStageAt: Date | null } {
  if (!terms) return { stage: "not-licensed", nextStageAt: null };
  return stageOf(termDates(terms), now);
}

/** The stage at `now` from a source's (or a merged entitlement's) dates. A null end never ends. */
export function stageOf(
  dates: { endsAt: Date | null; readOnlyAt: Date | null; lockedAt: Date | null },
  now: Date = new Date(),
): { stage: LicenseStage; nextStageAt: Date | null } {
  const { endsAt, readOnlyAt, lockedAt } = dates;
  if (!endsAt || !readOnlyAt || !lockedAt) return { stage: "active", nextStageAt: null };
  const at = now.getTime();
  const expiringAt = new Date(endsAt.getTime() - WARNING_DAYS * DAY_MS);
  if (at < expiringAt.getTime()) return { stage: "active", nextStageAt: expiringAt };
  if (at < endsAt.getTime()) return { stage: "expiring", nextStageAt: endsAt };
  if (at < readOnlyAt.getTime()) return { stage: "grace", nextStageAt: readOnlyAt };
  if (at < lockedAt.getTime()) return { stage: "read-only", nextStageAt: lockedAt };
  return { stage: "locked", nextStageAt: null };
}

/** Stages in which the module is fully usable (FR-015). */
export function isUsable(stage: LicenseStage): boolean {
  return stage === "active" || stage === "expiring" || stage === "grace";
}
