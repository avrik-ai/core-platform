/**
 * An org's authorization data (research R8, R15): every current policy, which sets each role includes, assignments,
 * team memberships and what's disabled. The same shape is the bundle backends fetch (contracts/http.md), so the
 * console, the Go helper and the shared fixtures all decide from identical data.
 *
 * Snapshots are cached per process, keyed by the org's and the built-ins' version counters, which database triggers
 * bump on every access-relevant change; each request reads the counters once.
 */
import "server-only";

import { and, eq, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { policies, roleAssignments, roles, serviceAccounts } from "../../db/schema/access";
import { apps, entitlements } from "../../db/schema/apps";
import { authzVersions, permissionSets, permissionSetVersions, rolePermissionSets } from "../../db/schema/authz";
import { orgMembers } from "../../db/schema/identity";
import { teamMembers, teams } from "../../db/schema/teams";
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
  /** The org's entitlements: module id → expiry as an ISO time, or null for none. */
  entitlements?: Record<string, string | null>;
  disabled: { users: string[]; apps: string[]; teams: string[]; serviceAccounts: string[] };
  /** The action hierarchy. */
  actions: { id: string; parents: string[] }[];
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
  /** Module id → expiry in milliseconds, or null for no expiry. */
  entitlements: Map<string, number | null>;
  actionParents: Map<string, string[]>;
};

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
    entitlements: new Map(
      Object.entries(bundle.entitlements ?? {}).map(([module, expires]) => [
        module,
        expires === null ? null : Date.parse(expires),
      ]),
    ),
    actionParents: new Map(bundle.actions.map((action) => [action.id, action.parents])),
  };
}

/** The action hierarchy of a definition, in bundle form. */
export function bundleActions(definition: AuthzDefinition): AuthzBundle["actions"] {
  const all = [
    ...[...definition.actions.values()].map((action) => ({ id: action.id, parents: action.parents })),
    ...[...definition.groups.values()].map((group) => ({ id: group.id, parents: group.parents })),
  ];
  return all.sort((a, b) => a.id.localeCompare(b.id));
}

export type Versions = { org: number; builtins: number; key: string };

/** The org's and built-ins' version counters: one primary-key read per request (research R8). */
export async function readVersions(db: CorePlatformDatabase, orgId: string): Promise<Versions> {
  const rows = await db
    .select({ key: authzVersions.key, version: authzVersions.version })
    .from(authzVersions)
    .where(inArray(authzVersions.key, [`org:${orgId}`, "builtins"]));
  const org = Number(rows.find((row) => row.key !== "builtins")?.version ?? 0);
  const builtins = Number(rows.find((row) => row.key === "builtins")?.version ?? 0);
  return { org, builtins, key: `${org}.${builtins}` };
}

/** Reads an org's data into a bundle. `ruleLabel` names a rule for explanations. */
export async function loadBundle(
  db: CorePlatformDatabase,
  definition: AuthzDefinition,
  orgId: string,
  versions: Versions,
  ruleLabel: (rule: unknown, index: number) => string = (_rule, index) => `Rule ${index + 1}`,
): Promise<AuthzBundle> {
  const sets = await db
    .select({
      id: permissionSets.id,
      orgId: permissionSets.orgId,
      kind: permissionSets.kind,
      name: permissionSets.name,
      versionId: permissionSetVersions.id,
      rules: permissionSetVersions.rules,
      guardrail: permissionSetVersions.guardrail,
    })
    .from(permissionSets)
    .innerJoin(
      permissionSetVersions,
      and(
        eq(permissionSetVersions.permissionSetId, permissionSets.id),
        eq(permissionSetVersions.version, permissionSets.currentVersion),
      ),
    )
    .where(and(or(eq(permissionSets.orgId, orgId), isNull(permissionSets.orgId)), isNull(permissionSets.removedAt)));

  const versionIds = sets.map((set) => set.versionId);
  const generated = versionIds.length
    ? await db
        .select({
          id: policies.id,
          text: policies.cedarText,
          versionId: policies.permissionSetVersionId,
          ruleIndex: policies.ruleIndex,
        })
        .from(policies)
        .where(inArray(policies.permissionSetVersionId, versionIds))
    : [];
  const system = await db
    .select({ id: policies.id, text: policies.cedarText, key: policies.systemKey })
    .from(policies)
    .where(isNotNull(policies.systemKey));

  const roleRows = await db
    .select({ id: roles.id, name: roles.name })
    .from(roles)
    .where(or(eq(roles.orgId, orgId), isNull(roles.orgId)));
  const links = await db
    .select({ roleId: rolePermissionSets.roleId, setId: rolePermissionSets.permissionSetId })
    .from(rolePermissionSets)
    .where(or(eq(rolePermissionSets.orgId, orgId), isNull(rolePermissionSets.orgId)));
  const assignmentRows = await db.select().from(roleAssignments).where(eq(roleAssignments.orgId, orgId));
  const teamRows = await db
    .select({ id: teams.id, name: teams.name, removedAt: teams.removedAt })
    .from(teams)
    .where(eq(teams.orgId, orgId));
  const memberRows = await db
    .select({ teamId: teamMembers.teamId, userId: teamMembers.userId })
    .from(teamMembers)
    .where(eq(teamMembers.orgId, orgId));
  const appRows = await db
    .select({ id: apps.id, name: apps.name, removedAt: apps.removedAt, enabledModules: apps.enabledModules })
    .from(apps)
    .where(eq(apps.orgId, orgId));
  const disabledAccounts = await db
    .select({ id: serviceAccounts.id })
    .from(serviceAccounts)
    .where(
      and(
        eq(serviceAccounts.orgId, orgId),
        or(isNotNull(serviceAccounts.removedAt), ne(serviceAccounts.status, "active")),
      ),
    );
  const inactiveMembers = await db
    .select({ userId: orgMembers.userId })
    .from(orgMembers)
    .where(and(eq(orgMembers.orgId, orgId), ne(orgMembers.status, "active")));
  const entitlementRows = await db
    .select({ moduleId: entitlements.moduleId, expiresAt: entitlements.expiresAt })
    .from(entitlements)
    .where(eq(entitlements.orgId, orgId));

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
    paidModules: [...definition.modules.values()]
      .filter((module) => module.declaration.license?.required === true)
      .map((module) => module.id)
      .sort(),
    entitlements: Object.fromEntries(
      entitlementRows
        .sort((a, b) => a.moduleId.localeCompare(b.moduleId))
        .map((row) => [row.moduleId, row.expiresAt ? row.expiresAt.toISOString() : null]),
    ),
    disabled: {
      users: inactiveMembers.map((row) => row.userId).sort(),
      apps: appRows
        .filter((row) => row.removedAt)
        .map((row) => row.id)
        .sort(),
      teams: teamRows
        .filter((row) => row.removedAt)
        .map((row) => row.id)
        .sort(),
      serviceAccounts: disabledAccounts.map((row) => row.id).sort(),
    },
    actions: bundleActions(definition),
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
    bundle.policies[policy.id] = policy.text;
    const rules = (set.rules as unknown[]) ?? [];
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

/** A per-process LRU of org snapshots (research R8). */
export class SnapshotCache {
  private readonly entries = new Map<string, { versions: string; snapshot: OrgSnapshot }>();
  private readonly loading = new Map<string, Promise<OrgSnapshot>>();

  constructor(private readonly capacity = 200) {}

  /** For tests: how many times a snapshot was loaded from the database. */
  loads = 0;

  async get(orgId: string, versions: Versions, load: () => Promise<AuthzBundle>): Promise<OrgSnapshot> {
    const cached = this.entries.get(orgId);
    if (cached && cached.versions === versions.key) {
      this.entries.delete(orgId);
      this.entries.set(orgId, cached);
      return cached.snapshot;
    }
    const pendingKey = `${orgId}@${versions.key}`;
    let pending = this.loading.get(pendingKey);
    if (!pending) {
      pending = load().then((bundle) => indexBundle(bundle));
      this.loading.set(pendingKey, pending);
      this.loads++;
    }
    try {
      const snapshot = await pending;
      this.entries.delete(orgId);
      this.entries.set(orgId, { versions: versions.key, snapshot });
      while (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value as string);
      return snapshot;
    } finally {
      this.loading.delete(pendingKey);
    }
  }
}
