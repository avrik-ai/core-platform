/**
 * An org's authorization data (research R8, R15): every current policy, which sets each role includes, assignments,
 * team memberships and what's disabled. The same shape is the bundle backends fetch (contracts/http.md), so the
 * console, the Go helper and the shared fixtures all decide from identical data.
 *
 * Snapshots are cached per process, keyed by the org's and the built-ins' version counters, which database triggers
 * bump on every access-relevant change; each request reads the counters once.
 */
import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import type { policies, roleAssignments, roles, serviceAccounts } from "../../db/schema/access";
import type { apps, entitlements } from "../../db/schema/apps";
import {
  authzVersions,
  type permissionSets,
  type permissionSetVersions,
  type rolePermissionSets,
} from "../../db/schema/authz";
import type { orgMembers } from "../../db/schema/identity";
import { moduleSeats } from "../../db/schema/license";
import type { teamMembers, teams } from "../../db/schema/teams";
import { effectiveApps, effectiveSeats } from "../license/derive";
import type { LicensePublicKey } from "../license/keys";
import { type GrantRow, orgLicensing } from "../license/org-licensing";
import type { LicenseRefusal } from "../license/verify";
import { policyText } from "../trust/cipher";
import type { KeyCache } from "../trust/seal";
import { loadVerifiedState, rejectedOf, rowsOf } from "../trust/state";
import { keysOf } from "../trust/verify";
import { type CompileTarget, compileRule } from "./compiler";
import type { ActionLevel } from "./declarations";
import { ruleAvailable, storedRule } from "./rule-kinds";
import { guardrailSchema } from "./rules";
import type { AuthzDefinition } from "./schema";

export const BUNDLE_FORMAT = 1;

export type PolicyLabel = {
  kind: "rule" | "guardrail" | "system";
  /** The actions or groups the policy names, or "all"; absent means any. Lets a check skip policies for other actions. */
  actions?: string[] | "all";
  permissionSetId?: string;
  permissionSet?: string;
  ruleIndex?: number;
  rule?: string;
};

/** A paid module's licensing terms (feature 009, contracts/authz-bundle.md). Times are ISO; null means no end. */
export type BundleLicensing = {
  endsAt?: string | null;
  readOnlyAt: string | null;
  lockedAt: string | null;
  /** User ids with an effective seat. Present only when the module has a seat limit. */
  seats?: string[];
  /** User ids holding a seat past a lowered seat limit. Present only when there are some. */
  overLimitSeats?: string[];
  /** App ids over a lowered App limit. Present only when there are some. */
  overLimitApps?: string[];
};

export type BundleAssignment = {
  id: string;
  role: string;
  user?: string;
  team?: string;
  serviceAccount?: string;
  app: string | null;
};

/** The bundle format (contracts/http.md, "Bundles"). Plain JSON. */
export type AuthzBundle = {
  format: 1;
  org: string;
  /** Present when the org's or the built-ins' records don't verify (docs/security.md): the bundle grants nothing. */
  locked?: true;
  /** "<org version>.<builtins version>" */
  version: string;
  /** Every policy a check in this org might need, by id, as Cedar text. */
  policies: Record<string, string>;
  /** The system policies' ids (research R12). */
  system: string[];
  /** Guardrail policies and the Apps they cover. */
  guardrails: { policy: string; set: string; apps: "all" | string[] }[];
  /** Role-kind permission sets that aren't removed, and their current policies. */
  permissionSets: Record<string, string[]>;
  /** Every role available in the org (built-in and the org's), and the sets it includes. */
  roles: Record<string, string[]>;
  assignments: BundleAssignment[];
  /** Team id → its members' user ids. */
  teams: Record<string, string[]>;
  /** Every App of the org, removed ones too. */
  apps: string[];
  /** Each live App's enabled modules (feature 005, research R9). A module's actions are denied in other Apps. */
  appModules: Record<string, string[]>;
  /**
   * Feature 007 (research R8): modules declared with `license.required`, sorted. Their actions are denied unless the
   * org holds an unexpired entitlement. Optional: a bundle without it applies no entitlement gate, as its producer did.
   */
  paidModules?: string[];
  /**
   * Feature 012: actions extensions declare, with their licensed feature and what they're for (research R10). Only
   * the console uses it; backends ignore it.
   */
  extensionActions?: Record<string, { feature: string; use: "read" | "remove" | "change" }>;
  /**
   * The org's entitlements: module id → when its actions stop being allowed by a consumer that predates feature 009,
   * as an ISO time, or null for none. Since feature 009 this is the read-only start (research R7), so older consumers
   * fail closed.
   */
  entitlements?: Record<string, string | null>;
  /** Feature 009: each entitled module's licensing terms. Absent from older producers. */
  licensing?: Record<string, BundleLicensing>;
  /** Feature 009: the license keys covering the org, for paid modules' own verification (research R12). */
  licenseKeys?: string[];
  /**
   * Feature 009: when a license source locks, which can lower the merged seats or App limit. Nothing bumps the
   * version then, so consumers build or fetch the bundle again once this passes.
   */
  licensingRefreshAt?: string;
  /** Feature 009: stored keys that fail verification now, with their reason. They contribute nothing. */
  invalidLicenseKeys?: { scope: "org" | "installation"; reason: LicenseRefusal }[];
  disabled: { users: string[]; apps: string[]; teams: string[]; serviceAccounts: string[] };
  /**
   * The action hierarchy. `level` is the action's declared level (feature 009); groups have none. `appliesTo` is an
   * action's resource types, as Cedar types; groups have none (code review 2026-11-11, P1 #11).
   */
  actions: { id: string; parents: string[]; level?: ActionLevel; appliesTo?: string[] }[];
  /**
   * Each module resource type's scope, by Cedar type: "app" ones are always in an App. A backend refuses a type that
   * isn't listed, an "app" resource without its App, and an action on a type it doesn't apply to, as the console does.
   * Absent from older producers.
   */
  resourceTypes?: Record<string, "app" | "org-or-app">;
  /**
   * The attributes every check on a resource type must pass, by Cedar type, sorted. A backend denies a check that
   * leaves one out, as the console does. Absent when no installed module declares one.
   */
  requiredAttributes?: Record<string, string[]>;
  /** Feature 011: the module events backends may record, sorted by id, with their Cedar resource types. */
  events?: { id: string; resourceTypes: string[] }[];
  labels: {
    policies: Record<string, PolicyLabel>;
    roles: Record<string, string>;
    permissionSets: Record<string, string>;
    teams: Record<string, string>;
    apps: Record<string, string>;
  };
};

/** A bundle with lookup indexes, built once per snapshot. */
export type OrgSnapshot = {
  bundle: AuthzBundle;
  teamsByUser: Map<string, string[]>;
  /** Assignments by holder: "user:<id>", "team:<id>" or "sa:<id>". */
  assignmentsByHolder: Map<string, BundleAssignment[]>;
  disabled: { users: Set<string>; apps: Set<string>; teams: Set<string>; serviceAccounts: Set<string> };
  apps: Set<string>;
  appModules: Map<string, Set<string>>;
  /** Null when the bundle has no `paidModules`, so no entitlement gate applies. */
  paidModules: Set<string> | null;
  /** Feature 012: extension actions with a licensed feature. */
  extensionActions: Map<string, { feature: string; use: "read" | "remove" | "change" }>;
  /** Module id → expiry in milliseconds, or null for no expiry. */
  entitlements: Map<string, number | null>;
  /** Feature 009: module id → its licensing terms, in milliseconds. */
  licensing: Map<string, IndexedLicensing>;
  /** Feature 009: when to build the snapshot again, in milliseconds; null when no licensing change is due. */
  refreshAt: number | null;
  actionParents: Map<string, string[]>;
  actionLevels: Map<string, ActionLevel>;
};

export type IndexedLicensing = {
  endsAt: number | null;
  readOnlyAt: number | null;
  lockedAt: number | null;
  seats: Set<string> | null;
  overLimitSeats: Set<string>;
  overLimitApps: Set<string>;
};

const time = (value: string | null | undefined) => (value === null || value === undefined ? null : Date.parse(value));

export function indexBundle(bundle: AuthzBundle): OrgSnapshot {
  const teamsByUser = new Map<string, string[]>();
  for (const [team, members] of Object.entries(bundle.teams)) {
    for (const user of members) teamsByUser.set(user, [...(teamsByUser.get(user) ?? []), team]);
  }
  const assignmentsByHolder = new Map<string, BundleAssignment[]>();
  for (const assignment of bundle.assignments) {
    const key = assignment.user
      ? `user:${assignment.user}`
      : assignment.team
        ? `team:${assignment.team}`
        : `sa:${assignment.serviceAccount}`;
    const list = assignmentsByHolder.get(key) ?? [];
    list.push(assignment);
    assignmentsByHolder.set(key, list);
  }
  return {
    bundle,
    teamsByUser,
    assignmentsByHolder,
    disabled: {
      users: new Set(bundle.disabled.users),
      apps: new Set(bundle.disabled.apps),
      teams: new Set(bundle.disabled.teams),
      serviceAccounts: new Set(bundle.disabled.serviceAccounts),
    },
    apps: new Set(bundle.apps),
    appModules: new Map(Object.entries(bundle.appModules ?? {}).map(([app, modules]) => [app, new Set(modules)])),
    paidModules: bundle.paidModules ? new Set(bundle.paidModules) : null,
    extensionActions: new Map(Object.entries(bundle.extensionActions ?? {})),
    entitlements: new Map(
      Object.entries(bundle.entitlements ?? {}).map(([module, expires]) => [
        module,
        expires === null ? null : Date.parse(expires),
      ]),
    ),
    licensing: new Map(
      Object.entries(bundle.licensing ?? {}).map(([module, terms]) => [
        module,
        {
          endsAt: time(terms.endsAt),
          readOnlyAt: time(terms.readOnlyAt),
          lockedAt: time(terms.lockedAt),
          seats: terms.seats ? new Set(terms.seats) : null,
          overLimitSeats: new Set(terms.overLimitSeats ?? []),
          overLimitApps: new Set(terms.overLimitApps ?? []),
        },
      ]),
    ),
    refreshAt: time(bundle.licensingRefreshAt),
    actionParents: new Map(bundle.actions.map((action) => [action.id, action.parents])),
    actionLevels: new Map(
      bundle.actions.filter((action) => action.level).map((action) => [action.id, action.level as ActionLevel]),
    ),
  };
}

/** The action hierarchy of a definition, in bundle form. */
export function bundleActions(definition: AuthzDefinition): AuthzBundle["actions"] {
  const all = [
    ...[...definition.actions.values()].map((action) => ({
      id: action.id,
      parents: action.parents,
      level: action.level,
      appliesTo: action.resourceTypes
        .map((name) => definition.modules.get(action.module)?.resourceTypes.get(name)?.cedarType)
        .filter((type): type is string => type !== undefined)
        .sort(),
    })),
    ...[...definition.groups.values()].map((group) => ({ id: group.id, parents: group.parents })),
  ];
  return all.sort((a, b) => a.id.localeCompare(b.id));
}

/** Each module resource type's scope, by Cedar type. Platform::Org and platform::App aren't listed. */
export function bundleResourceTypes(definition: AuthzDefinition): NonNullable<AuthzBundle["resourceTypes"]> {
  const types: NonNullable<AuthzBundle["resourceTypes"]> = {};
  for (const [cedarType, type] of [...definition.resourceTypesByCedar].sort(([a], [b]) => a.localeCompare(b))) {
    if (type.module !== "platform") types[cedarType] = type.scope;
  }
  return types;
}

/** The attributes each resource type requires on every check, by Cedar type. Types with none aren't listed. */
export function bundleRequiredAttributes(definition: AuthzDefinition): Record<string, string[]> {
  const required: Record<string, string[]> = {};
  for (const [cedarType, type] of [...definition.resourceTypesByCedar].sort(([a], [b]) => a.localeCompare(b))) {
    const names = requiredAttributes(type);
    if (names.length > 0) required[cedarType] = names;
  }
  return required;
}

/** A resource type's required attribute names, sorted. */
export function requiredAttributes(type: { attributes: Record<string, { required?: boolean }> }): string[] {
  return Object.entries(type.attributes)
    .filter(([, attribute]) => attribute.required === true)
    .map(([name]) => name)
    .sort();
}

/** The module events a definition declares, in bundle form (feature 011). */
export function bundleEvents(definition: AuthzDefinition): NonNullable<AuthzBundle["events"]> {
  return [...definition.events.values()]
    .map((event) => ({ id: event.id, resourceTypes: [...event.resourceTypes].sort() }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The org's and built-ins' version counters. `key` is the bundle's version; `stamp` also counts every change the
 * platform sealed (src/server/trust), so a cached snapshot is rebuilt from verified rows after any of them.
 */
export type Versions = { org: number; builtins: number; key: string; stamp?: string };

/** The org's and built-ins' version counters: one primary-key read per request (research R8). */
export async function readVersions(db: CorePlatformDatabase, orgId: string): Promise<Versions> {
  const rows = await db
    .select({ key: authzVersions.key, version: authzVersions.version, seq: authzVersions.seq })
    .from(authzVersions)
    .where(inArray(authzVersions.key, [`org:${orgId}`, "builtins"]));
  const orgRow = rows.find((row) => row.key !== "builtins");
  const builtinRow = rows.find((row) => row.key === "builtins");
  const org = Number(orgRow?.version ?? 0);
  const builtins = Number(builtinRow?.version ?? 0);
  return {
    org,
    builtins,
    key: `${org}.${builtins}`,
    stamp: `${org}.${builtins}.${orgRow?.seq ?? 0}.${builtinRow?.seq ?? 0}`,
  };
}

/**
 * The Cedar to evaluate for a stored rule. A rule that's fully available keeps its stored text. One whose action,
 * resource type or condition isn't available (an unknown kind, or one that no longer fits its type) fails closed: an Allow is left out
 * (null), and a Deny applies without its conditions, which denies at least as much. A Deny that can't even be compiled
 * without them keeps its stored text, which still denies.
 */
export function effectivePolicyText(
  definition: AuthzDefinition,
  set: { id: string; kind: string; orgId: string | null; guardrail: unknown },
  orgId: string,
  stored: unknown,
  text: string,
): string | null {
  if (ruleAvailable(definition, stored)) return text;
  const rule = storedRule(stored) ?? (stored as { effect?: string } | undefined);
  if (rule?.effect !== "deny") return null;
  const parsed = storedRule(stored);
  if (!parsed) return text;
  try {
    const target: CompileTarget =
      set.kind === "guardrail"
        ? {
            kind: "guardrail",
            setId: set.id,
            orgId: set.orgId ?? orgId,
            guardrail: guardrailSchema.parse(set.guardrail ?? { apps: "all", exemptRoleIds: [] }),
          }
        : { kind: "role", setId: set.id };
    return compileRule(definition, { ...parsed, conditions: [] }, target);
  } catch {
    return text;
  }
}

/**
 * Reads an org's data into a bundle, from rows that verify (src/server/trust/state.ts): the org's and the built-ins'.
 * When either is locked, the bundle grants nothing. `ruleLabel` names a rule for explanations.
 */
export async function loadBundle(
  db: CorePlatformDatabase,
  definition: AuthzDefinition,
  orgId: string,
  versions: Versions,
  ruleLabel: (rule: unknown, index: number) => string = (_rule, index) => `Rule ${index + 1}`,
  options: { licenseKeys?: LicensePublicKey[] | undefined; now?: Date | undefined; keys?: KeyCache | undefined } = {},
): Promise<AuthzBundle> {
  const keys = options.keys ?? (await keysOf(db));
  const orgState = await loadVerifiedState(db, keys, `org:${orgId}`);
  const builtinState = await loadVerifiedState(db, keys, "builtins");
  // Policy text is stored encrypted, bound to its record; one that doesn't decrypt there locks, like a failed seal.
  const texts = new Map<string, string>();
  let undecryptable = false;
  for (const policy of [
    ...rowsOf<typeof policies.$inferSelect>(builtinState, "policies"),
    ...rowsOf<typeof policies.$inferSelect>(orgState, "policies"),
  ]) {
    const text = policyText(keys, policy);
    if (text === null) undecryptable = true;
    else texts.set(policy.id, text);
  }
  const locked = orgState.locked ?? builtinState.locked ?? (undecryptable ? { check: "policy-decrypt" } : null);
  type SetRow = typeof permissionSets.$inferSelect;
  type VersionRow = typeof permissionSetVersions.$inferSelect;
  type PolicyRow = typeof policies.$inferSelect;
  const both = <T>(table: string) => (locked ? [] : [...rowsOf<T>(builtinState, table), ...rowsOf<T>(orgState, table)]);
  const orgRows = <T>(table: string) => (locked ? [] : rowsOf<T>(orgState, table));

  const versionsBySet = new Map<string, VersionRow[]>();
  for (const version of both<VersionRow>("permission_set_versions")) {
    const list = versionsBySet.get(version.permissionSetId) ?? [];
    list.push(version);
    versionsBySet.set(version.permissionSetId, list);
  }
  const sets = both<SetRow>("permission_sets")
    .filter((set) => !set.removedAt)
    .flatMap((set) => {
      const current = versionsBySet.get(set.id)?.find((version) => version.version === set.currentVersion);
      return current
        ? [
            {
              id: set.id,
              orgId: set.orgId,
              kind: set.kind,
              name: set.name,
              versionId: current.id,
              rules: current.rules,
              guardrail: current.guardrail,
            },
          ]
        : [];
    });
  const versionIds = new Set(sets.map((set) => set.versionId));
  const policyRows = both<PolicyRow>("policies");
  const generated = policyRows
    .filter((policy) => policy.permissionSetVersionId && versionIds.has(policy.permissionSetVersionId))
    .map((policy) => ({
      id: policy.id,
      text: texts.get(policy.id) as string,
      versionId: policy.permissionSetVersionId,
      ruleIndex: policy.ruleIndex,
    }));
  const system = policyRows
    .filter((policy) => policy.systemKey !== null)
    .map((policy) => ({ id: policy.id, text: texts.get(policy.id) as string, key: policy.systemKey }));
  const roleRows = both<typeof roles.$inferSelect>("roles").map((role) => ({ id: role.id, name: role.name }));
  const links = both<typeof rolePermissionSets.$inferSelect>("role_permission_sets").map((link) => ({
    roleId: link.roleId,
    setId: link.permissionSetId,
  }));
  const assignmentRows = orgRows<typeof roleAssignments.$inferSelect>("role_assignments");
  const teamRows = orgRows<typeof teams.$inferSelect>("teams");
  const memberRows = orgRows<typeof teamMembers.$inferSelect>("team_members");
  const appRows = orgRows<typeof apps.$inferSelect>("apps");
  // A membership, service account, team or App whose record doesn't verify is treated as disabled: dropping it could
  // lift a suspension, since what it says can't be trusted either way.
  const rejected = <T>(table: string) => rejectedOf<T>(orgState, table);
  const disabledAccounts = [
    ...orgRows<typeof serviceAccounts.$inferSelect>("service_accounts").filter(
      (account) => account.removedAt !== null || account.status !== "active",
    ),
    ...rejected<typeof serviceAccounts.$inferSelect>("service_accounts"),
  ];
  const inactiveMembers = [
    ...orgRows<typeof orgMembers.$inferSelect>("org_members").filter((member) => member.status !== "active"),
    ...rejected<typeof orgMembers.$inferSelect>("org_members"),
  ];
  const rejectedTeams = rejected<typeof teams.$inferSelect>("teams").map((team) => team.id);
  const rejectedApps = rejected<typeof apps.$inferSelect>("apps").map((app) => app.id);
  const entitlementRows = orgRows<typeof entitlements.$inferSelect>("entitlements").map((row) => ({
    moduleId: row.moduleId,
    expiresAt: row.expiresAt,
    limits: row.limits,
    graceDays: row.graceDays,
    readOnlyDays: row.readOnlyDays,
  }));
  const licensing = await loadLicensing(db, definition, orgId, {
    grants: entitlementRows,
    apps: appRows,
    seats: orgRows<typeof moduleSeats.$inferSelect>("module_seats"),
    keys: options.licenseKeys,
    now: options.now,
  });

  const required = bundleRequiredAttributes(definition);
  const bundle: AuthzBundle = {
    format: BUNDLE_FORMAT,
    org: orgId,
    version: versions.key,
    policies: {},
    system: [],
    guardrails: [],
    permissionSets: {},
    roles: {},
    assignments: [],
    teams: {},
    apps: appRows.map((row) => row.id).sort(),
    appModules: Object.fromEntries(
      appRows
        .filter((row) => !row.removedAt)
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((row) => [row.id, [...row.enabledModules].sort()]),
    ),
    ...(locked ? { locked: true } : {}),
    paidModules: [
      ...[...definition.modules.values()]
        .filter((module) => module.declaration.license?.required === true)
        .map((module) => module.id),
      ...definition.features.keys(),
    ].sort(),
    extensionActions: Object.fromEntries(
      [...definition.actions.values()]
        .filter((action) => action.extension?.feature)
        .map((action) => [
          action.id,
          { feature: action.extension?.feature as string, use: action.extension?.use ?? "change" },
        ]),
    ),
    entitlements: Object.fromEntries(
      Object.entries(licensing.licensing).map(([module, terms]) => [module, terms.readOnlyAt]),
    ),
    licensing: licensing.licensing,
    licenseKeys: licensing.keys,
    ...(licensing.derived.changesAt ? { licensingRefreshAt: licensing.derived.changesAt.toISOString() } : {}),
    ...(licensing.invalid.length ? { invalidLicenseKeys: licensing.invalid } : {}),
    disabled: {
      users: [...new Set(inactiveMembers.map((row) => row.userId))].sort(),
      apps: [...new Set([...appRows.filter((row) => row.removedAt).map((row) => row.id), ...rejectedApps])].sort(),
      teams: [...new Set([...teamRows.filter((row) => row.removedAt).map((row) => row.id), ...rejectedTeams])].sort(),
      serviceAccounts: [...new Set(disabledAccounts.map((row) => row.id))].sort(),
    },
    actions: bundleActions(definition),
    resourceTypes: bundleResourceTypes(definition),
    ...(Object.keys(required).length > 0 ? { requiredAttributes: required } : {}),
    events: bundleEvents(definition),
    labels: { policies: {}, roles: {}, permissionSets: {}, teams: {}, apps: {} },
  };
  for (const row of system) {
    bundle.policies[row.id] = row.text;
    bundle.system.push(row.id);
    bundle.labels.policies[row.id] = {
      kind: "system",
      rule: row.key === "org-boundary" ? "Requests can't reach another org" : "This key is limited to one App",
    };
  }
  bundle.system.sort();
  const setById = new Map(sets.map((set) => [set.versionId, set]));
  for (const set of sets) {
    bundle.labels.permissionSets[set.id] = set.name;
    if (set.kind === "role") bundle.permissionSets[set.id] = [];
  }
  for (const policy of generated.sort((a, b) => (a.ruleIndex ?? 0) - (b.ruleIndex ?? 0))) {
    const set = setById.get(policy.versionId as string);
    if (!set) continue;
    const rules = (set.rules as unknown[]) ?? [];
    const text = effectivePolicyText(definition, set, orgId, rules[policy.ruleIndex ?? 0], policy.text);
    // An Allow whose condition kind, action or resource type is gone grants nothing (feature 012, FR-022).
    if (text === null) continue;
    bundle.policies[policy.id] = text;
    const rule = rules[policy.ruleIndex ?? 0] as
      | { module?: string; resourceType?: string; actions?: string[] | "all" }
      | undefined;
    const actions: string[] | "all" =
      !rule || rule.module === "*" || !rule.actions
        ? "all"
        : rule.actions === "all"
          ? [`${rule.module}:${String(rule.resourceType).toLowerCase()}:*`]
          : rule.actions;
    bundle.labels.policies[policy.id] = {
      actions,
      kind: set.kind === "guardrail" ? "guardrail" : "rule",
      permissionSetId: set.id,
      permissionSet: set.name,
      ruleIndex: policy.ruleIndex ?? 0,
      rule: ruleLabel(rules[policy.ruleIndex ?? 0], policy.ruleIndex ?? 0),
    };
    if (set.kind === "role") bundle.permissionSets[set.id]?.push(policy.id);
    else {
      const apps = (set.guardrail as { apps?: "all" | string[] } | null)?.apps ?? "all";
      bundle.guardrails.push({ policy: policy.id, set: set.id, apps });
    }
  }
  for (const role of roleRows) {
    bundle.roles[role.id] = [];
    bundle.labels.roles[role.id] = role.name;
  }
  for (const link of links) {
    if (bundle.roles[link.roleId] && bundle.permissionSets[link.setId]) bundle.roles[link.roleId]?.push(link.setId);
  }
  for (const row of assignmentRows) {
    bundle.assignments.push({
      id: row.id,
      role: row.roleId,
      ...(row.userId ? { user: row.userId } : {}),
      ...(row.teamId ? { team: row.teamId } : {}),
      ...(row.serviceAccountId ? { serviceAccount: row.serviceAccountId } : {}),
      app: row.appId,
    });
  }
  for (const team of teamRows) {
    bundle.teams[team.id] = [];
    bundle.labels.teams[team.id] = team.name;
  }
  for (const member of memberRows) bundle.teams[member.teamId]?.push(member.userId);
  for (const app of appRows) bundle.labels.apps[app.id] = app.name;
  return bundle;
}

/**
 * Feature 009 (research R6, R7): the org's licensing terms, derived from its key, the installation key and its
 * grants. Keys are verified again with the keys this process accepts, so a test-signed key stops counting on a
 * production build (FR-004).
 */
export async function loadLicensing(
  db: CorePlatformDatabase,
  definition: AuthzDefinition,
  orgId: string,
  input: {
    grants: GrantRow[];
    apps: AppStampRow[];
    /** The org's seats, already verified; read here when not given. */
    seats?: { moduleId: string; userId: string; assignedAt: Date }[];
    keys?: LicensePublicKey[] | undefined;
    now?: Date | undefined;
  },
) {
  const derived = await orgLicensing(db, orgId, {
    grants: input.grants,
    installedModules: new Set(definition.modules.keys()),
    keys: input.keys,
    now: input.now,
  });
  const withSeatLimit = [...derived.modules.values()].filter((module) => module.limits.seats !== undefined);
  const seatRows = withSeatLimit.length
    ? input.seats
      ? input.seats.filter((row) => withSeatLimit.some((module) => module.moduleId === row.moduleId))
      : await db
          .select({ moduleId: moduleSeats.moduleId, userId: moduleSeats.userId, assignedAt: moduleSeats.assignedAt })
          .from(moduleSeats)
          .where(
            and(
              eq(moduleSeats.orgId, orgId),
              inArray(
                moduleSeats.moduleId,
                withSeatLimit.map((module) => module.moduleId),
              ),
            ),
          )
    : [];
  // Only modules with an App limit need when each App turned them on.
  const enabledAt = [...derived.modules.values()].some((module) => module.limits.apps !== undefined)
    ? appsEnabledAt(input.apps)
    : [];
  const result: Record<string, BundleLicensing> = {};
  for (const module of derived.modules.values()) {
    const terms: BundleLicensing = {
      endsAt: module.endsAt?.toISOString() ?? null,
      readOnlyAt: module.readOnlyAt?.toISOString() ?? null,
      lockedAt: module.lockedAt?.toISOString() ?? null,
    };
    if (module.limits.seats !== undefined) {
      const seats = effectiveSeats(
        seatRows.filter((row) => row.moduleId === module.moduleId),
        module.limits.seats,
      );
      terms.seats = seats.effective.sort();
      if (seats.over.length) terms.overLimitSeats = seats.over.sort();
    }
    if (module.limits.apps !== undefined) {
      const apps = effectiveApps(
        enabledAt
          .filter((app) => app.modules.has(module.moduleId))
          .map((app) => ({ appId: app.id, enabledAt: app.enabledAt(module.moduleId) })),
        module.limits.apps,
      );
      if (apps.over.length) terms.overLimitApps = apps.over.sort();
    }
    result[module.moduleId] = terms;
  }
  return {
    licensing: result,
    keys: derived.keys.map((key) => key.key),
    invalid: derived.invalidKeys,
    derived,
  };
}

/** The live Apps, with when each turned each module on: modules on before feature 009 take the App's creation. */
function appsEnabledAt(rows: AppStampRow[]) {
  return rows
    .filter((row) => !row.removedAt)
    .map((row) => ({
      id: row.id,
      modules: new Set(row.enabledModules),
      enabledAt: (module: string) => {
        const at = row.modulesEnabledAt?.[module];
        return at ? new Date(at) : (row.createdAt ?? new Date(0));
      },
    }));
}

type AppStampRow = {
  id: string;
  removedAt: Date | null;
  enabledModules: string[];
  createdAt?: Date;
  modulesEnabledAt?: Record<string, string>;
};

/** A per-process LRU of org snapshots (research R8). */
export class SnapshotCache {
  private readonly entries = new Map<string, { versions: string; snapshot: OrgSnapshot }>();
  private readonly loading = new Map<string, Promise<OrgSnapshot>>();

  constructor(private readonly capacity = 200) {}

  /** For tests: how many times a snapshot was loaded from the database. */
  loads = 0;

  async get(orgId: string, versions: Versions, load: () => Promise<AuthzBundle>): Promise<OrgSnapshot> {
    const cached = this.entries.get(orgId);
    // A licensing change due by time (feature 009) rebuilds the snapshot at the same version.
    const due = cached?.snapshot.refreshAt != null && Date.now() >= cached.snapshot.refreshAt;
    const stamp = versions.stamp ?? versions.key;
    if (cached && cached.versions === stamp && !due) {
      this.entries.delete(orgId);
      this.entries.set(orgId, cached);
      return cached.snapshot;
    }
    const pendingKey = `${orgId}@${stamp}`;
    let pending = this.loading.get(pendingKey);
    if (!pending) {
      pending = load().then((bundle) => indexBundle(bundle));
      this.loading.set(pendingKey, pending);
      this.loads++;
    }
    try {
      const snapshot = await pending;
      this.entries.delete(orgId);
      this.entries.set(orgId, { versions: stamp, snapshot });
      while (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value as string);
      return snapshot;
    } finally {
      this.loading.delete(pendingKey);
    }
  }
}
