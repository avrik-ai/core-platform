/**
 * What the console shell shows about licensing (feature 009, research R10 and R13): each paid module's terms, the
 * notices for people who manage the license (FR-024), and who holds a module's roles, for seats. Everything is read
 * from the authorization snapshot, so it adds no query.
 */
import "server-only";

import type { OrgSnapshot } from "../authz/snapshot";
import { WARNING_DAYS } from "./stage";

const DAY_MS = 86_400_000;

export type LicenseTermsView = { endsAt: string | null; readOnlyAt: string | null; lockedAt: string | null };

export type LicenseNotice =
  | { kind: "expiring" | "grace" | "read-only"; module: string; label: string; at: string }
  | { kind: "over-seat-limit" | "over-app-limit"; module: string; label: string; count: number }
  | { kind: "waiting-for-seats"; module: string; label: string; count: number }
  | { kind: "invalid-key"; scope: "org" | "installation"; reason: string };

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/** Each paid module's terms, for the shell's screens. */
export function licenseTerms(snapshot: OrgSnapshot | null, moduleIds: string[]): Record<string, LicenseTermsView> {
  const out: Record<string, LicenseTermsView> = {};
  if (!snapshot) return out;
  for (const id of moduleIds) {
    const terms = snapshot.licensing.get(id);
    if (terms)
      out[id] = { endsAt: iso(terms.endsAt), readOnlyAt: iso(terms.readOnlyAt), lockedAt: iso(terms.lockedAt) };
  }
  return out;
}

/**
 * The users holding any role that grants one of the module's actions, directly or through a team, for the whole org
 * or one App. Disabled members and removed teams don't count.
 */
export function moduleRoleHolders(snapshot: OrgSnapshot, moduleId: string): Set<string> {
  const { bundle } = snapshot;
  const grants = (policy: string) => {
    const actions = bundle.labels.policies[policy]?.actions;
    return actions === "all" || (actions ?? []).some((action) => action.startsWith(`${moduleId}:`));
  };
  const roles = new Set(
    Object.entries(bundle.roles)
      .filter(([, sets]) => sets.some((set) => (bundle.permissionSets[set] ?? []).some(grants)))
      .map(([role]) => role),
  );
  const holders = new Set<string>();
  for (const assignment of bundle.assignments) {
    if (!roles.has(assignment.role)) continue;
    if (assignment.app !== null && snapshot.disabled.apps.has(assignment.app)) continue;
    if (assignment.user) holders.add(assignment.user);
    if (assignment.team && !snapshot.disabled.teams.has(assignment.team))
      for (const user of bundle.teams[assignment.team] ?? []) holders.add(user);
  }
  for (const user of snapshot.disabled.users) holders.delete(user);
  return holders;
}

/** The shell's notices for people with `platform:license:manage` (FR-024), each with the next stage's date. */
export function licenseNoticesFor(
  snapshot: OrgSnapshot | null,
  modules: { id: string; label: string }[],
  now: number = Date.now(),
): LicenseNotice[] {
  if (!snapshot) return [];
  const notices: LicenseNotice[] = [];
  for (const module of modules) {
    if (!snapshot.paidModules?.has(module.id)) continue;
    const terms = snapshot.licensing.get(module.id);
    if (!terms) continue;
    const { endsAt, readOnlyAt, lockedAt } = terms;
    const base = { module: module.id, label: module.label };
    if (endsAt !== null && readOnlyAt !== null && lockedAt !== null && now < lockedAt) {
      if (now >= readOnlyAt) notices.push({ kind: "read-only", ...base, at: iso(lockedAt) as string });
      else if (now >= endsAt) notices.push({ kind: "grace", ...base, at: iso(readOnlyAt) as string });
      else if (now >= endsAt - WARNING_DAYS * DAY_MS)
        notices.push({ kind: "expiring", ...base, at: iso(endsAt) as string });
    }
    if (lockedAt !== null && now >= lockedAt) continue;
    if (terms.overLimitSeats.size) notices.push({ kind: "over-seat-limit", ...base, count: terms.overLimitSeats.size });
    if (terms.overLimitApps.size) notices.push({ kind: "over-app-limit", ...base, count: terms.overLimitApps.size });
    if (terms.seats) {
      const waiting = [...moduleRoleHolders(snapshot, module.id)].filter(
        (user) => !terms.seats?.has(user) && !terms.overLimitSeats.has(user),
      ).length;
      if (waiting) notices.push({ kind: "waiting-for-seats", ...base, count: waiting });
    }
  }
  for (const key of snapshot.bundle.invalidLicenseKeys ?? [])
    notices.push({ kind: "invalid-key", scope: key.scope, reason: key.reason });
  return notices;
}
