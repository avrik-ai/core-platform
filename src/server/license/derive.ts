/**
 * Deriving an org's entitlements (feature 009, research R6). Entitlements aren't stored: they're combined, whenever
 * an authorization snapshot is built, from the org's key, the installation's key and the org's billing grants (the
 * `entitlements` rows). Removing a key therefore can't touch a grant, and revoking a grant can't touch a key (FR-011).
 */
import "server-only";

import { type LicenseStage, stageOf, type TermDates, termDates } from "./stage";
import type { LicenseRefusal, VerifyResult } from "./verify";

export type LicenseSource = "org-key" | "installation-key" | "subscription";
export type Limits = { seats?: number | undefined; apps?: number | undefined };

/** A billing grant: an `entitlements` row. */
export type GrantInput = {
  moduleId: string;
  limits: Limits;
  endsAt: Date | null;
  graceDays: number | null;
  readOnlyDays: number | null;
};

export type KeyInput = { scope: "org" | "installation"; result: VerifyResult };

export type DerivedEntitlement = TermDates & {
  moduleId: string;
  /** The highest of each limit among sources that aren't locked. Absent means unlimited. */
  limits: Limits;
  sources: LicenseSource[];
  /** False when this console doesn't include the module. */
  installed: boolean;
  stage: LicenseStage;
  nextStageAt: Date | null;
};

export type DerivedLicensing = {
  modules: Map<string, DerivedEntitlement>;
  /** The highest edition among keys that aren't locked, shown as the org's plan. */
  plan: "pro" | "enterprise" | null;
  /** Keys that fail verification now, with their reason. They contribute nothing. */
  invalidKeys: { scope: "org" | "installation"; reason: LicenseRefusal }[];
  /**
   * The next time a source locks, which can lower a merged limit or the plan; null when none will. The authorization
   * snapshot is built again at that time, since nothing else changes its version then.
   */
  changesAt: Date | null;
};

type Candidate = { source: LicenseSource; dates: TermDates; limits: Limits; locked: boolean };

const time = (date: Date | null) => (date ? date.getTime() : Number.POSITIVE_INFINITY);
/** The latest of the dates, with null (no end) counting as latest. */
const latest = (dates: (Date | null)[]): Date | null => {
  const at = Math.max(...dates.map(time));
  return at === Number.POSITIVE_INFINITY ? null : new Date(at);
};
const DAY_MS = 86_400_000;

function mergeLimits(candidates: Candidate[]): Limits {
  const live = candidates.filter((candidate) => !candidate.locked);
  const pool = live.length ? live : candidates;
  const result: Limits = {};
  for (const name of ["seats", "apps"] as const) {
    // A source with no value for a limit makes it unlimited.
    if (pool.some((candidate) => candidate.limits[name] === undefined)) continue;
    result[name] = Math.max(...pool.map((candidate) => candidate.limits[name] as number));
  }
  return result;
}

export function deriveEntitlements(input: {
  keys: KeyInput[];
  grants: GrantInput[];
  installedModules?: ReadonlySet<string> | undefined;
  now?: Date | undefined;
}): DerivedLicensing {
  const now = input.now ?? new Date();
  const byModule = new Map<string, Candidate[]>();
  const add = (moduleId: string, candidate: Candidate) =>
    byModule.set(moduleId, [...(byModule.get(moduleId) ?? []), candidate]);
  const invalidKeys: DerivedLicensing["invalidKeys"] = [];
  let plan: DerivedLicensing["plan"] = null;

  for (const key of input.keys) {
    const { result } = key;
    // An ended key is still a source, so its modules show as locked rather than not licensed.
    const ended = !result.ok && result.reason === "ended";
    const license = result.ok || ended ? result.license : undefined;
    if (!license) {
      if (!result.ok) invalidKeys.push({ scope: key.scope, reason: result.reason });
      continue;
    }
    const dates = termDates({
      endsAt: license.endsAt,
      graceDays: license.graceDays,
      readOnlyDays: license.readOnlyDays,
    });
    const locked = !result.ok;
    if (!locked && (plan === null || license.edition === "enterprise")) plan = license.edition;
    for (const [moduleId, limits] of Object.entries(license.modules)) {
      add(moduleId, { source: key.scope === "org" ? "org-key" : "installation-key", dates, limits, locked });
    }
  }
  for (const grant of input.grants) {
    const dates = termDates({ endsAt: grant.endsAt, graceDays: grant.graceDays, readOnlyDays: grant.readOnlyDays });
    const locked = dates.lockedAt !== null && now.getTime() >= dates.lockedAt.getTime();
    add(grant.moduleId, { source: "subscription", dates, limits: grant.limits, locked });
  }

  const modules = new Map<string, DerivedEntitlement>();
  for (const [moduleId, candidates] of [...byModule.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    // The module is as usable as its most usable source: each stage boundary is the latest among the sources, with
    // no end counting as latest. So a source still active keeps the module active however long another lapsed one's
    // read-only period runs, and the module locks only once every source has locked.
    const endsAt = latest(candidates.map((candidate) => candidate.dates.endsAt));
    const readOnlyAt = latest(candidates.map((candidate) => candidate.dates.readOnlyAt));
    const lockedAt = latest(candidates.map((candidate) => candidate.dates.lockedAt));
    const dates: TermDates = {
      endsAt,
      readOnlyAt,
      lockedAt,
      graceDays: endsAt && readOnlyAt ? Math.round((readOnlyAt.getTime() - endsAt.getTime()) / DAY_MS) : 0,
      readOnlyDays: readOnlyAt && lockedAt ? Math.round((lockedAt.getTime() - readOnlyAt.getTime()) / DAY_MS) : 0,
    };
    const { stage, nextStageAt } = stageOf(dates, now);
    const order: LicenseSource[] = ["org-key", "installation-key", "subscription"];
    modules.set(moduleId, {
      moduleId,
      ...dates,
      limits: mergeLimits(candidates),
      sources: order.filter((source) => candidates.some((candidate) => candidate.source === source)),
      installed: input.installedModules ? input.installedModules.has(moduleId) : true,
      stage,
      nextStageAt,
    });
  }
  // A source locking later can lower a merged limit or the plan.
  const upcoming = [...byModule.values()]
    .flat()
    .map((candidate) => candidate.dates.lockedAt)
    .filter((at): at is Date => at !== null && at.getTime() > now.getTime())
    .map((at) => at.getTime());
  return { modules, plan, invalidKeys, changesAt: upcoming.length ? new Date(Math.min(...upcoming)) : null };
}

/** The effective seats (FR-034): the earliest-assigned, up to the limit. The rest are over it. */
export function effectiveSeats(
  seats: { userId: string; assignedAt: Date }[],
  limit: number | undefined,
): { effective: string[]; over: string[] } {
  const ordered = [...seats].sort(
    (a, b) => a.assignedAt.getTime() - b.assignedAt.getTime() || a.userId.localeCompare(b.userId),
  );
  const cut = limit ?? ordered.length;
  return {
    effective: ordered.slice(0, cut).map((seat) => seat.userId),
    over: ordered.slice(cut).map((seat) => seat.userId),
  };
}

/** The effective Apps (FR-034): those that turned the module on earliest, up to the limit. The rest are over it. */
export function effectiveApps(
  apps: { appId: string; enabledAt: Date }[],
  limit: number | undefined,
): { effective: string[]; over: string[] } {
  const ordered = [...apps].sort(
    (a, b) => a.enabledAt.getTime() - b.enabledAt.getTime() || a.appId.localeCompare(b.appId),
  );
  const cut = limit ?? ordered.length;
  return {
    effective: ordered.slice(0, cut).map((app) => app.appId),
    over: ordered.slice(cut).map((app) => app.appId),
  };
}
