/**
 * Custom roles, permission sets and guardrails (contracts/server-authz.md, "Administration"; FR-022 to FR-028).
 * Rules are stored as JSON; each save compiles them to new, immutable policies, validated against the combined
 * schema. Nothing here returns Cedar text.
 */
import "server-only";

import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";

import { newId } from "../../db/ids";
import type { CorePlatformDatabase } from "../../db/migrate";
import { policies, roleAssignments, roles } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { permissionSets, permissionSetVersions, rolePermissionSets } from "../../db/schema/authz";
import { CorePlatformAdminError } from "../auth/admin";
import { encryptPolicy } from "../trust/cipher";
import { keysOf } from "../trust/verify";
import { type Access, decideOne, ensureReady } from "./access";
import {
  type AdminActor,
  actorFor,
  auditActorOf,
  canGrantAnything,
  checkGrants,
  checkLockout,
  freshBundle,
  notFound,
  orgOf,
  requireAllowed,
  sourceOf,
} from "./admin";
import { recordAdminChange } from "./audit";
import { CompileError, compileRule } from "./compiler";
import { validatePolicies } from "./engine";
import { heldDenies, lockOrg, lockoutProblem, missingGrants } from "./grants";
import { featureProblem } from "./loader";
import {
  type GuardrailSettings,
  guardrailSchema,
  type PermissionCondition,
  type PermissionRule,
  ruleSchema,
  rulesSchema,
} from "./rules";
import type { AuthzDefinition } from "./schema";
import { type AuthzBundle, indexBundle } from "./snapshot";
import { type Change, diffRules, type Marker, markersFor, problemsFor, summarizeSet, warningsFor } from "./summaries";

const isUuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);

export type RoleSummary = {
  id: string;
  name: string;
  description: string | null;
  scope: "org" | "app" | "app_only";
  builtIn: boolean;
  moduleId: string | null;
  permissionSets: { id: string; name: string }[];
  assignments: number;
};

export type PermissionSetSummary = {
  id: string;
  name: string;
  description: string | null;
  kind: "role" | "guardrail";
  builtIn: boolean;
  moduleId: string | null;
  currentVersion: number;
  roles: number;
  updatedAt: string;
};

export type PermissionSetVersionInfo = {
  version: number;
  rules: PermissionRule[];
  guardrail: GuardrailSettings | null;
  summary: string;
  author: string | null;
  createdAt: string;
  rolledBackFrom: number | null;
};

export type PermissionSetDetail = PermissionSetSummary & {
  version: PermissionSetVersionInfo;
  versions: Omit<PermissionSetVersionInfo, "rules" | "guardrail" | "summary">[];
  includedIn: { id: string; name: string }[];
  markers: Marker[];
};

export type PermissionSetDraft = {
  id?: string;
  kind: "role" | "guardrail";
  name: string;
  description?: string;
  rules: PermissionRule[];
  guardrail?: GuardrailSettings;
};

export type PermissionSetPreview = {
  summary: string[];
  changes: Change[];
  affected: { roles: { id: string; name: string }[]; users: number; teams: number; serviceAccounts: number };
  problems: string[];
  warnings: string[];
};

// ---------------------------------------------------------------------------------------------------------------
// Shared reads

async function roleRow(db: CorePlatformDatabase, orgId: string, id: string) {
  if (!isUuid(id)) return null;
  const [row] = await db
    .select()
    .from(roles)
    .where(and(eq(roles.id, id), or(eq(roles.orgId, orgId), isNull(roles.orgId))));
  return row ?? null;
}

async function setRow(db: CorePlatformDatabase, orgId: string, id: string) {
  if (!isUuid(id)) return null;
  const [row] = await db
    .select()
    .from(permissionSets)
    .where(
      and(
        eq(permissionSets.id, id),
        or(eq(permissionSets.orgId, orgId), isNull(permissionSets.orgId)),
        isNull(permissionSets.removedAt),
      ),
    );
  return row ?? null;
}

async function versionRow(db: CorePlatformDatabase, setId: string, version: number) {
  const [row] = await db
    .select()
    .from(permissionSetVersions)
    .where(and(eq(permissionSetVersions.permissionSetId, setId), eq(permissionSetVersions.version, version)));
  return row ?? null;
}

function parseRules(value: unknown): PermissionRule[] {
  return (value as unknown[]).map((rule) => ruleSchema.parse(rule));
}

function names(bundle: AuthzBundle) {
  return { apps: bundle.labels.apps, roles: bundle.labels.roles };
}

/** Where the roles including a set are assigned: "all" when any is assigned for the whole org. */
function assignedScopes(bundle: AuthzBundle, setId: string): { scopes: (string | null)[]; roles: string[] } {
  const roleIds = Object.entries(bundle.roles)
    .filter(([, sets]) => sets.includes(setId))
    .map(([role]) => role);
  const scopes = new Set<string | null>();
  for (const assignment of bundle.assignments) if (roleIds.includes(assignment.role)) scopes.add(assignment.app);
  return { scopes: [...scopes], roles: roleIds };
}

function affected(bundle: AuthzBundle, roleIds: string[]) {
  const users = new Set<string>();
  const teams = new Set<string>();
  const accounts = new Set<string>();
  for (const assignment of bundle.assignments) {
    if (!roleIds.includes(assignment.role)) continue;
    if (assignment.user) users.add(assignment.user);
    if (assignment.serviceAccount) accounts.add(assignment.serviceAccount);
    if (assignment.team) {
      teams.add(assignment.team);
      for (const user of bundle.teams[assignment.team] ?? []) users.add(user);
    }
  }
  return {
    roles: roleIds.map((id) => ({ id, name: bundle.labels.roles[id] ?? id })),
    users: users.size,
    teams: teams.size,
    serviceAccounts: accounts.size,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Roles

async function roleSummaries(db: CorePlatformDatabase, orgId: string, where?: string[]): Promise<RoleSummary[]> {
  const rows = await db
    .select()
    .from(roles)
    .where(and(or(eq(roles.orgId, orgId), isNull(roles.orgId)), where ? inArray(roles.id, where) : sql`true`))
    .orderBy(roles.name);
  // Built-ins from before feature 004 have no key and no sets; they aren't offered.
  const usable = rows.filter((row) => row.orgId !== null || row.builtinKey !== null);
  const ids = usable.map((row) => row.id);
  const links = ids.length
    ? await db
        .select({ roleId: rolePermissionSets.roleId, id: permissionSets.id, name: permissionSets.name })
        .from(rolePermissionSets)
        .innerJoin(permissionSets, eq(permissionSets.id, rolePermissionSets.permissionSetId))
        .where(and(inArray(rolePermissionSets.roleId, ids), isNull(permissionSets.removedAt)))
    : [];
  const counts = ids.length
    ? await db
        .select({ roleId: roleAssignments.roleId, n: sql<number>`count(*)::int` })
        .from(roleAssignments)
        .where(and(eq(roleAssignments.orgId, orgId), inArray(roleAssignments.roleId, ids)))
        .groupBy(roleAssignments.roleId)
    : [];
  return usable.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    scope: row.scope,
    builtIn: row.orgId === null,
    moduleId: row.moduleId,
    permissionSets: links.filter((link) => link.roleId === row.id).map((link) => ({ id: link.id, name: link.name })),
    assignments: counts.find((count) => count.roleId === row.id)?.n ?? 0,
  }));
}

export async function listRolesAs(actor: AdminActor, input: { module?: string } = {}): Promise<RoleSummary[]> {
  const orgId = orgOf(actor);
  await requireAllowed(actor, "platform:role:read");
  await ensureReady(actor.internals);
  const all = await roleSummaries(actor.internals.db, orgId);
  return input.module ? all.filter((role) => role.moduleId === input.module) : all;
}

export async function getRoleAs(actor: AdminActor, input: { id: string }): Promise<RoleSummary> {
  const orgId = orgOf(actor);
  await requireAllowed(actor, "platform:role:read");
  const row = await roleRow(actor.internals.db, orgId, input.id);
  if (!row) throw notFound();
  const [summary] = await roleSummaries(actor.internals.db, orgId, [row.id]);
  if (!summary) throw notFound();
  return summary;
}

function checkName(name: unknown, max = 100): string {
  const value = typeof name === "string" ? name.trim() : "";
  if (
    !value ||
    value.length > max ||
    [...value].some((char) => (char.codePointAt(0) ?? 0) < 0x20 || char === "\u007f")
  ) {
    throw new CorePlatformAdminError("invalid", `A name of 1 to ${max} characters is required.`, {
      problems: [`A name of 1 to ${max} characters is required.`],
    });
  }
  return value;
}

function checkDescription(description: unknown): string | null {
  if (description === undefined || description === null || description === "") return null;
  if (typeof description !== "string" || description.length > 1000) {
    throw new CorePlatformAdminError("invalid", "A description can be up to 1,000 characters.", {
      problems: ["A description can be up to 1,000 characters."],
    });
  }
  return description;
}

async function usableSets(db: CorePlatformDatabase, orgId: string, ids: string[]) {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 50 || !ids.every(isUuid)) {
    throw new CorePlatformAdminError("invalid", "Choose 1 to 50 permission sets.", {
      problems: ["Choose 1 to 50 permission sets."],
    });
  }
  const rows = await db
    .select()
    .from(permissionSets)
    .where(
      and(
        inArray(permissionSets.id, ids),
        eq(permissionSets.kind, "role"),
        or(eq(permissionSets.orgId, orgId), isNull(permissionSets.orgId)),
        isNull(permissionSets.removedAt),
      ),
    );
  if (rows.length !== new Set(ids).size) throw notFound();
  return rows;
}

function uniqueViolation(error: unknown): boolean {
  const code =
    (error as { code?: string; cause?: { code?: string } }).code ??
    (error as { cause?: { code?: string } }).cause?.code;
  return code === "23505";
}

export async function createRoleAs(
  actor: AdminActor,
  input: { name: string; description?: string; scope: "org" | "app"; permissionSetIds: string[] },
): Promise<RoleSummary> {
  const orgId = orgOf(actor);
  await requireAllowed(actor, "platform:role:manage");
  const name = checkName(input.name);
  const description = checkDescription(input.description);
  if (input.scope !== "org" && input.scope !== "app")
    throw new CorePlatformAdminError("invalid", "Choose whether the role is for the whole org or for Apps.");
  await ensureReady(actor.internals);
  const id = newId();
  await actor.internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await lockOrg(db, orgId);
    const sets = await usableSets(db, orgId, input.permissionSetIds);
    try {
      await db.insert(roles).values({ id, orgId, name, description, scope: input.scope });
    } catch (error) {
      if (uniqueViolation(error)) throw new CorePlatformAdminError("taken", `A role named "${name}" already exists.`);
      throw error;
    }
    await db.insert(rolePermissionSets).values(sets.map((set) => ({ roleId: id, permissionSetId: set.id, orgId })));
    await recordAdminChange(db, {
      action: "platform:role:created",
      orgId,
      actor: auditActorOf(actor),
      source: sourceOf(actor),
      resourceType: "platform::Role",
      resourceId: id,
      after: {
        name,
        description,
        scope: input.scope,
        permissionSets: sets.map((set) => ({ id: set.id, name: set.name })),
      },
    });
  });
  return getRoleAs(actor, { id });
}

export async function copyRoleAs(actor: AdminActor, input: { id: string; name: string }): Promise<RoleSummary> {
  const orgId = orgOf(actor);
  await requireAllowed(actor, "platform:role:manage");
  const source = await getRoleAs(actor, { id: input.id });
  if (source.scope === "app_only" || source.permissionSets.length === 0) {
    throw new CorePlatformAdminError("invalid", `${source.name} can't be copied.`, {
      problems: [`${source.name} can't be copied.`],
    });
  }
  const copy = await createRoleAs(actor, {
    name: input.name,
    description: source.description ?? `A copy of ${source.name}.`,
    scope: source.scope === "org" ? "org" : "app",
    permissionSetIds: source.permissionSets.map((set) => set.id),
  });
  await recordAdminChange(actor.internals.db, {
    action: "platform:role:copied",
    orgId,
    actor: auditActorOf(actor),
    source: sourceOf(actor),
    resourceType: "platform::Role",
    resourceId: copy.id,
    details: { from: source.id },
  });
  return copy;
}

export async function updateRoleAs(
  actor: AdminActor,
  input: { id: string; name?: string; description?: string; permissionSetIds?: string[] },
): Promise<RoleSummary> {
  const orgId = orgOf(actor);
  await requireAllowed(actor, "platform:role:manage");
  const before = await getRoleAs(actor, { id: input.id });
  if (before.builtIn)
    throw new CorePlatformAdminError("invalid", "Built-in roles can't be changed. Copy one instead.", {
      problems: ["Built-in roles can't be changed. Copy one instead."],
    });
  const name = input.name === undefined ? before.name : checkName(input.name);
  const description = input.description === undefined ? before.description : checkDescription(input.description);
  await actor.internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await lockOrg(db, orgId);
    if (input.permissionSetIds) {
      const sets = await usableSets(db, orgId, input.permissionSetIds);
      const added = sets.filter((set) => !before.permissionSets.some((existing) => existing.id === set.id));
      const bundle = await freshBundle(actor.internals, db, orgId);
      const scopes = [...new Set(bundle.assignments.filter((a) => a.role === before.id).map((a) => a.app))];
      if (added.length > 0 && scopes.length > 0) {
        const addedRules: PermissionRule[] = [];
        for (const set of added) {
          const version = await versionRow(db, set.id, set.currentVersion);
          if (version) addedRules.push(...parseRules(version.rules));
        }
        await checkGrants(
          actor,
          db,
          bundle,
          scopes.map((scope) => ({ rules: addedRules, scope })),
        );
      }
      checkLockout({ ...bundle, roles: { ...bundle.roles, [before.id]: sets.map((set) => set.id) } });
      await db.delete(rolePermissionSets).where(eq(rolePermissionSets.roleId, before.id));
      await db
        .insert(rolePermissionSets)
        .values(sets.map((set) => ({ roleId: before.id, permissionSetId: set.id, orgId })));
    }
    try {
      await db.update(roles).set({ name, description }).where(eq(roles.id, before.id));
    } catch (error) {
      if (uniqueViolation(error)) throw new CorePlatformAdminError("taken", `A role named "${name}" already exists.`);
      throw error;
    }
    await recordAdminChange(db, {
      action: "platform:role:updated",
      orgId,
      actor: auditActorOf(actor),
      source: sourceOf(actor),
      resourceType: "platform::Role",
      resourceId: before.id,
      before: { name: before.name, description: before.description, permissionSets: before.permissionSets },
      after: {
        name,
        description,
        permissionSets: input.permissionSetIds ?? before.permissionSets.map((set) => set.id),
      },
    });
  });
  return getRoleAs(actor, { id: before.id });
}

export async function removeRoleAs(
  actor: AdminActor,
  input: { id: string; confirmAssignments: number },
): Promise<void> {
  const orgId = orgOf(actor);
  await requireAllowed(actor, "platform:role:manage");
  const role = await getRoleAs(actor, { id: input.id });
  if (role.builtIn)
    throw new CorePlatformAdminError("invalid", "Built-in roles can't be removed.", {
      problems: ["Built-in roles can't be removed."],
    });
  await actor.internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await lockOrg(db, orgId);
    const assigned = await db
      .select()
      .from(roleAssignments)
      .where(and(eq(roleAssignments.orgId, orgId), eq(roleAssignments.roleId, role.id)));
    if (assigned.length !== input.confirmAssignments) {
      throw new CorePlatformAdminError(
        "stale",
        `This role now has ${assigned.length} assignments. Review them and confirm again.`,
      );
    }
    const bundle = await freshBundle(actor.internals, db, orgId);
    const { [role.id]: _removed, ...rest } = bundle.roles;
    checkLockout({ ...bundle, roles: rest, assignments: bundle.assignments.filter((a) => a.role !== role.id) });
    for (const assignment of assigned) {
      await db.delete(roleAssignments).where(eq(roleAssignments.id, assignment.id));
      await recordAdminChange(db, {
        action: "platform:role:unassigned",
        orgId,
        appId: assignment.appId,
        actor: auditActorOf(actor),
        source: sourceOf(actor),
        resourceType: "platform::Role",
        resourceId: role.id,
        before: {
          id: assignment.id,
          userId: assignment.userId,
          teamId: assignment.teamId,
          serviceAccountId: assignment.serviceAccountId,
          appId: assignment.appId,
        },
        details: { reason: "role removed" },
      });
    }
    await db.delete(roles).where(eq(roles.id, role.id));
    await recordAdminChange(db, {
      action: "platform:role:removed",
      orgId,
      actor: auditActorOf(actor),
      source: sourceOf(actor),
      resourceType: "platform::Role",
      resourceId: role.id,
      before: { name: role.name, permissionSets: role.permissionSets, assignments: assigned.length },
    });
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Permission sets and guardrails

export async function listPermissionSetsAs(
  actor: AdminActor,
  input: { kind?: "role" | "guardrail" } = {},
): Promise<PermissionSetSummary[]> {
  const orgId = orgOf(actor);
  await requireAllowed(actor, "platform:policy:read");
  await ensureReady(actor.internals);
  const { db } = actor.internals;
  const rows = await db
    .select()
    .from(permissionSets)
    .where(
      and(
        or(eq(permissionSets.orgId, orgId), isNull(permissionSets.orgId)),
        isNull(permissionSets.removedAt),
        input.kind ? eq(permissionSets.kind, input.kind) : sql`true`,
      ),
    )
    .orderBy(permissionSets.name);
  const counts = rows.length
    ? await db
        .select({ setId: rolePermissionSets.permissionSetId, n: sql<number>`count(*)::int` })
        .from(rolePermissionSets)
        .where(
          and(
            inArray(
              rolePermissionSets.permissionSetId,
              rows.map((row) => row.id),
            ),
            or(eq(rolePermissionSets.orgId, orgId), isNull(rolePermissionSets.orgId)),
          ),
        )
        .groupBy(rolePermissionSets.permissionSetId)
    : [];
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    kind: row.kind,
    builtIn: row.orgId === null,
    moduleId: row.moduleId,
    currentVersion: row.currentVersion,
    roles: counts.find((count) => count.setId === row.id)?.n ?? 0,
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function getPermissionSetAs(
  actor: AdminActor,
  input: { id: string; version?: number },
): Promise<PermissionSetDetail> {
  const orgId = orgOf(actor);
  await requireAllowed(actor, "platform:policy:read");
  const { db, definition } = actor.internals;
  const set = await setRow(db, orgId, input.id);
  if (!set) throw notFound();
  const number = input.version ?? set.currentVersion;
  const version = Number.isInteger(number) ? await versionRow(db, set.id, number) : null;
  if (!version) throw notFound();
  const versions = await db
    .select()
    .from(permissionSetVersions)
    .where(eq(permissionSetVersions.permissionSetId, set.id))
    .orderBy(permissionSetVersions.version);
  const includedIn = await db
    .select({ id: roles.id, name: roles.name })
    .from(rolePermissionSets)
    .innerJoin(roles, eq(roles.id, rolePermissionSets.roleId))
    .where(and(eq(rolePermissionSets.permissionSetId, set.id), or(eq(roles.orgId, orgId), isNull(roles.orgId))));
  const rules = parseRules(version.rules);
  return {
    id: set.id,
    name: set.name,
    description: set.description,
    kind: set.kind,
    builtIn: set.orgId === null,
    moduleId: set.moduleId,
    currentVersion: set.currentVersion,
    roles: includedIn.length,
    updatedAt: set.updatedAt.toISOString(),
    version: {
      version: version.version,
      rules,
      guardrail: version.guardrail ? guardrailSchema.parse(version.guardrail) : null,
      summary: version.summary,
      author: version.authorLabel,
      createdAt: version.createdAt.toISOString(),
      rolledBackFrom: version.rolledBackFrom,
    },
    versions: versions.map((row) => ({
      version: row.version,
      author: row.authorLabel,
      createdAt: row.createdAt.toISOString(),
      rolledBackFrom: row.rolledBackFrom,
    })),
    includedIn,
    markers: markersFor(definition, rules),
  };
}

type Prepared = {
  draft: PermissionSetDraft;
  problems: string[];
  bundle: AuthzBundle;
  existing: Awaited<ReturnType<typeof setRow>>;
  currentRules: PermissionRule[] | null;
  currentGuardrail: GuardrailSettings | null;
  compiled: { id: string; text: string }[];
  setId: string;
  scopes: (string | null)[];
  roleIds: string[];
};

/** A condition as text with its fields in order, so equal conditions compare equal. */
function conditionKey(condition: PermissionCondition): string {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([key, item]) => [key, sorted(item)]),
          )
        : value;
  return JSON.stringify(sorted(condition));
}

/**
 * Feature 012 (FR-026): an extension's rule kinds are licensed with its feature. Without the license for changes, a
 * save may keep a set's conditions or remove them, but not add one or change one, which counts as adding it. Returns
 * the refusal for the first condition the draft adds without its license, or null.
 */
function conditionLicenseProblem(
  definition: AuthzDefinition,
  prepared: Prepared,
): { code: "module-read-only" | "module-not-entitled"; message: string } | null {
  const kept = new Map<string, number>();
  for (const rule of prepared.currentRules ?? []) {
    for (const condition of rule.conditions) {
      const key = conditionKey(condition);
      kept.set(key, (kept.get(key) ?? 0) + 1);
    }
  }
  let snapshot: ReturnType<typeof indexBundle> | null = null;
  for (const rule of prepared.draft.rules) {
    for (const condition of rule.conditions) {
      const key = conditionKey(condition);
      const left = kept.get(key) ?? 0;
      if (left > 0) {
        kept.set(key, left - 1);
        continue;
      }
      const feature = definition.ruleKindFeatures.get(condition.kind);
      if (!feature) continue;
      snapshot ??= indexBundle(prepared.bundle);
      const problem = featureProblem(snapshot, feature, "change");
      if (problem === "module-read-only" || problem === "module-not-entitled") {
        const label = definition.ruleKinds.get(condition.kind)?.label ?? condition.kind;
        return {
          code: problem,
          message: `"${label}" conditions need a license that includes ${feature}. You can remove conditions, but not add or change them.`,
        };
      }
    }
  }
  return null;
}

/** Validates and compiles a draft against the org's current data, collecting every problem in plain words. */
async function prepare(
  actor: AdminActor,
  db: CorePlatformDatabase,
  input: PermissionSetDraft,
  options: { forSave: boolean },
): Promise<Prepared> {
  const orgId = orgOf(actor);
  const { definition } = actor.internals;
  const problems: string[] = [];
  const kind = input.kind === "guardrail" ? "guardrail" : "role";
  const rulesParsed = rulesSchema.safeParse(input.rules);
  if (!rulesParsed.success)
    problems.push(
      ...rulesParsed.error.issues.map(
        (issue) => `${issue.path.length ? `Rule ${Number(issue.path[0]) + 1}: ` : ""}${issue.message}`,
      ),
    );
  let guardrail: GuardrailSettings | undefined;
  if (kind === "guardrail") {
    const parsed = guardrailSchema.safeParse(input.guardrail ?? { apps: "all", exemptRoleIds: [] });
    if (parsed.success) guardrail = parsed.data;
    else problems.push("Choose where the guardrail applies and which roles it exempts.");
  }
  const draft: PermissionSetDraft = {
    ...(input.id ? { id: input.id } : {}),
    kind,
    name: typeof input.name === "string" ? input.name.trim() : "",
    ...(input.description !== undefined ? { description: input.description } : {}),
    rules: rulesParsed.success ? rulesParsed.data : [],
    ...(guardrail ? { guardrail } : {}),
  };
  if (!draft.name || draft.name.length > 100) problems.push("A name of 1 to 100 characters is required.");
  if (
    input.description !== undefined &&
    input.description !== null &&
    (typeof input.description !== "string" || input.description.length > 1000)
  ) {
    problems.push("A description can be up to 1,000 characters.");
  }
  const existing = input.id ? await setRow(db, orgId, input.id) : null;
  if (input.id && !existing) throw notFound();
  if (existing?.orgId === null)
    problems.push("Built-in permission sets can't be changed. Copy the role that uses it instead.");
  if (existing && existing.kind !== kind)
    problems.push("A permission set can't change between role set and guardrail.");
  if (rulesParsed.success) problems.push(...problemsFor(definition, { kind, rules: draft.rules, guardrail }));

  const bundle = await freshBundle(actor.internals, db, orgId);
  // Apps and exempt roles must be this org's.
  if (guardrail) {
    if (guardrail.apps !== "all")
      for (const app of guardrail.apps)
        if (!bundle.apps.includes(app) || bundle.disabled.apps.includes(app))
          problems.push("The guardrail names an App that isn't in this org.");
    for (const role of guardrail.exemptRoleIds)
      if (!bundle.roles[role]) problems.push("The guardrail exempts a role that isn't in this org.");
  }
  for (const rule of draft.rules) {
    if (rule.scope.kind === "apps")
      for (const app of rule.scope.appIds)
        if (!bundle.apps.includes(app)) problems.push("A rule names an App that isn't in this org.");
  }

  const setId = existing?.id ?? input.id ?? newId();
  const compiled: { id: string; text: string }[] = [];
  if (problems.length === 0) {
    try {
      for (const rule of draft.rules) {
        compiled.push({
          id: newId(),
          text:
            kind === "role"
              ? compileRule(definition, rule, { kind: "role", setId })
              : compileRule(definition, rule, {
                  kind: "guardrail",
                  setId,
                  orgId,
                  guardrail: guardrail as GuardrailSettings,
                }),
        });
      }
      const errors = validatePolicies(definition.schema, Object.fromEntries(compiled.map((p) => [p.id, p.text])));
      if (errors.length > 0) {
        console.error("[core-platform] a permission set compiled to policies that don't validate", errors);
        problems.push("This permission set couldn't be saved. The error has been recorded.");
      }
    } catch (error) {
      if (!(error instanceof CompileError)) throw error;
      problems.push(`This permission set couldn't be saved: ${error.message}.`);
    }
  }

  let currentRules: PermissionRule[] | null = null;
  let currentGuardrail: GuardrailSettings | null = null;
  if (existing) {
    const current = await versionRow(db, existing.id, existing.currentVersion);
    if (current) {
      currentRules = parseRules(current.rules);
      currentGuardrail = current.guardrail ? guardrailSchema.parse(current.guardrail) : null;
    }
  }
  const { scopes, roles: roleIds } = assignedScopes(bundle, setId);

  // Exemptions are an owner-level decision, checked with Cedar like any other (FR-007a).
  if (kind === "guardrail" && actor.kind === "access") {
    const before = [...(currentGuardrail?.exemptRoleIds ?? [])].sort().join(",");
    const after = [...(guardrail?.exemptRoleIds ?? [])].sort().join(",");
    if (before !== after) {
      // Saving records the decision; a preview only asks.
      const allowed = options.forSave
        ? await actor.access.check("platform:guardrail:exempt", { type: "platform::Org" })
        : (
            await decideOne(actor.internals, {
              identity: actor.access.identity,
              scope: {},
              action: "platform:guardrail:exempt",
              resource: { type: "platform::Org" },
            })
          ).allowed;
      if (!allowed) problems.push("Only an Org Owner can change which roles a guardrail exempts.");
    }
  }
  return { draft, problems, bundle, existing, currentRules, currentGuardrail, compiled, setId, scopes, roleIds };
}

/** The bundle as it would be after saving these policies for the set. */
function bundleAfter(prepared: Prepared): AuthzBundle {
  const { bundle, setId, compiled, draft } = prepared;
  const policiesAfter = { ...bundle.policies };
  for (const policy of compiled) policiesAfter[policy.id] = policy.text;
  if (draft.kind === "role")
    return {
      ...bundle,
      policies: policiesAfter,
      permissionSets: { ...bundle.permissionSets, [setId]: compiled.map((p) => p.id) },
    };
  const apps = draft.guardrail?.apps ?? "all";
  return {
    ...bundle,
    policies: policiesAfter,
    guardrails: [
      ...bundle.guardrails.filter((g) => g.set !== setId),
      ...compiled.map((p) => ({ policy: p.id, set: setId, apps })),
    ],
  };
}

async function grantProblems(
  actor: AdminActor,
  prepared: Prepared,
  db: CorePlatformDatabase,
): Promise<{ problems: string[]; missing: { action: string; scope: string }[] }> {
  if (
    prepared.draft.kind !== "role" ||
    prepared.scopes.length === 0 ||
    actor.kind === "operator" ||
    (await canGrantAnything(actor))
  ) {
    return { problems: [], missing: [] };
  }
  const snapshot = indexBundle(prepared.bundle);
  const identity = actor.access.identity;
  const missing = missingGrants(
    actor.internals,
    snapshot,
    identity,
    prepared.scopes.map((scope) => ({ rules: prepared.draft.rules, scope })),
    await heldDenies(db, snapshot, identity),
  );
  return {
    missing,
    problems: missing.length
      ? [
          `You can't grant access you don't have yourself: ${missing.map((m) => `${m.action} (${m.scope})`).join(", ")}.`,
        ]
      : [],
  };
}

export async function previewPermissionSetAs(
  actor: AdminActor,
  input: PermissionSetDraft,
): Promise<PermissionSetPreview> {
  orgOf(actor);
  await requireAllowed(actor, "platform:policy:read");
  await ensureReady(actor.internals);
  const db = actor.internals.db;
  const prepared = await prepare(actor, db, input, { forSave: false });
  const { draft, bundle } = prepared;
  const problems = [...prepared.problems];
  if (problems.length === 0) {
    const license = conditionLicenseProblem(actor.internals.definition, prepared);
    if (license) problems.push(license.message);
    problems.push(...(await grantProblems(actor, prepared, db)).problems);
    const lockout = lockoutProblem(bundleAfter(prepared));
    if (lockout) problems.push(lockout);
  }
  const assignedApps = prepared.scopes.includes(null)
    ? ("all" as const)
    : prepared.scopes.length
      ? new Set(prepared.scopes as string[])
      : null;
  const before = prepared.currentRules
    ? { kind: draft.kind, rules: prepared.currentRules, guardrail: prepared.currentGuardrail ?? undefined }
    : null;
  return {
    summary: summarizeSet(actor.internals.definition, draft, names(bundle)),
    changes: diffRules(actor.internals.definition, before, draft, names(bundle)),
    affected: affected(bundle, prepared.roleIds),
    problems,
    warnings: warningsFor(draft, assignedApps, names(bundle)),
  };
}

async function writeVersion(
  actor: AdminActor,
  db: CorePlatformDatabase,
  prepared: Prepared,
  extra: { rolledBackFrom?: number; action: string },
) {
  const orgId = orgOf(actor);
  const { draft, existing, setId } = prepared;
  const version = existing ? existing.currentVersion + 1 : 1;
  const versionId = newId();
  const author = auditActorOf(actor);
  const summary = summarizeSet(actor.internals.definition, draft, names(prepared.bundle)).join(" ").slice(0, 20000);
  if (!existing) {
    try {
      await db.insert(permissionSets).values({
        id: setId,
        orgId,
        kind: draft.kind,
        name: draft.name,
        description: draft.description ?? null,
        currentVersion: 1,
      });
    } catch (error) {
      if (uniqueViolation(error))
        throw new CorePlatformAdminError("taken", `A permission set named "${draft.name}" already exists.`);
      throw error;
    }
  }
  await db.insert(permissionSetVersions).values({
    id: versionId,
    permissionSetId: setId,
    orgId,
    version,
    rules: draft.rules,
    guardrail: draft.kind === "guardrail" ? (draft.guardrail as Record<string, unknown>) : null,
    summary,
    rolledBackFrom: extra.rolledBackFrom ?? null,
    authorType: author.type,
    authorId: author.type === "system" ? null : author.id,
    authorLabel: author.label ?? null,
  });
  if (prepared.compiled.length) {
    // Stored encrypted, bound to the policy's own record (docs/security.md).
    const keys = await keysOf(db);
    await db.insert(policies).values(
      prepared.compiled.map((policy, index) => ({
        id: policy.id,
        orgId,
        kind: "static" as const,
        cedarText: encryptPolicy(
          keys,
          {
            id: policy.id,
            orgId,
            kind: "static",
            permissionSetVersionId: versionId,
            ruleIndex: index,
            systemKey: null,
          },
          policy.text,
        ),
        permissionSetVersionId: versionId,
        ruleIndex: index,
      })),
    );
  }
  if (existing) {
    try {
      await db
        .update(permissionSets)
        .set({ currentVersion: version, name: draft.name, description: draft.description ?? existing.description })
        .where(eq(permissionSets.id, setId));
    } catch (error) {
      if (uniqueViolation(error))
        throw new CorePlatformAdminError("taken", `A permission set named "${draft.name}" already exists.`);
      throw error;
    }
  }
  await recordAdminChange(db, {
    action: extra.action,
    orgId,
    actor: author,
    source: sourceOf(actor),
    resourceType: draft.kind === "guardrail" ? "platform::Guardrail" : "platform::PermissionSet",
    resourceId: setId,
    before: prepared.currentRules
      ? { version: existing?.currentVersion, rules: prepared.currentRules, guardrail: prepared.currentGuardrail }
      : undefined,
    after: { version, rules: draft.rules, guardrail: draft.guardrail ?? null, name: draft.name },
    ...(extra.rolledBackFrom ? { details: { rolledBackFrom: extra.rolledBackFrom } } : {}),
  });
}

export async function savePermissionSetAs(
  actor: AdminActor,
  input: PermissionSetDraft & { baseVersion: number | null },
): Promise<PermissionSetDetail> {
  const orgId = orgOf(actor);
  await requireAllowed(actor, "platform:policy:manage");
  await ensureReady(actor.internals);
  let setId = "";
  await actor.internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await lockOrg(db, orgId);
    const prepared = await prepare(actor, db, input, { forSave: true });
    setId = prepared.setId;
    if ((prepared.existing?.currentVersion ?? null) !== (input.baseVersion ?? null)) {
      throw new CorePlatformAdminError(
        "stale",
        "This permission set changed since you opened it. Reload it to see the changes.",
      );
    }
    if (prepared.problems.length > 0)
      throw new CorePlatformAdminError("invalid", prepared.problems[0] as string, { problems: prepared.problems });
    const license = conditionLicenseProblem(actor.internals.definition, prepared);
    if (license) throw new CorePlatformAdminError(license.code, license.message);
    const grants = await grantProblems(actor, prepared, db);
    if (grants.missing.length > 0)
      throw new CorePlatformAdminError("escalation", grants.problems[0] as string, { missing: grants.missing });
    checkLockout(bundleAfter(prepared));
    await writeVersion(actor, db, prepared, {
      action: prepared.draft.kind === "guardrail" ? "platform:guardrail:saved" : "platform:permission-set:saved",
    });
  });
  return getPermissionSetAs(actor, { id: setId });
}

export async function rollbackPermissionSetAs(
  actor: AdminActor,
  input: { id: string; toVersion: number; baseVersion: number },
): Promise<PermissionSetDetail> {
  const orgId = orgOf(actor);
  await requireAllowed(actor, "platform:policy:manage");
  const set = await setRow(actor.internals.db, orgId, input.id);
  if (!set) throw notFound();
  const target = Number.isInteger(input.toVersion)
    ? await versionRow(actor.internals.db, set.id, input.toVersion)
    : null;
  if (!target) throw notFound();
  await ensureReady(actor.internals);
  await actor.internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await lockOrg(db, orgId);
    const prepared = await prepare(
      actor,
      db,
      {
        id: set.id,
        kind: set.kind,
        name: set.name,
        ...(set.description ? { description: set.description } : {}),
        rules: parseRules(target.rules),
        ...(target.guardrail ? { guardrail: guardrailSchema.parse(target.guardrail) } : {}),
      },
      { forSave: true },
    );
    if (prepared.existing?.currentVersion !== input.baseVersion) {
      throw new CorePlatformAdminError(
        "stale",
        "This permission set changed since you opened it. Reload it to see the changes.",
      );
    }
    if (prepared.problems.length > 0)
      throw new CorePlatformAdminError("invalid", prepared.problems[0] as string, { problems: prepared.problems });
    const license = conditionLicenseProblem(actor.internals.definition, prepared);
    if (license) throw new CorePlatformAdminError(license.code, license.message);
    const grants = await grantProblems(actor, prepared, db);
    if (grants.missing.length > 0)
      throw new CorePlatformAdminError("escalation", grants.problems[0] as string, { missing: grants.missing });
    checkLockout(bundleAfter(prepared));
    await writeVersion(actor, db, prepared, {
      rolledBackFrom: input.toVersion,
      action: "platform:permission-set:rolled-back",
    });
  });
  return getPermissionSetAs(actor, { id: set.id });
}

export async function removePermissionSetAs(actor: AdminActor, input: { id: string }): Promise<void> {
  const orgId = orgOf(actor);
  await requireAllowed(actor, "platform:policy:manage");
  const set = await setRow(actor.internals.db, orgId, input.id);
  if (!set) throw notFound();
  if (set.orgId === null)
    throw new CorePlatformAdminError("invalid", "Built-in permission sets can't be removed.", {
      problems: ["Built-in permission sets can't be removed."],
    });
  await actor.internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await lockOrg(db, orgId);
    const bundle = await freshBundle(actor.internals, db, orgId);
    const { [set.id]: _gone, ...restSets } = bundle.permissionSets;
    const rolesAfter = Object.fromEntries(
      Object.entries(bundle.roles).map(([role, sets]) => [role, sets.filter((s) => s !== set.id)]),
    );
    checkLockout({
      ...bundle,
      permissionSets: restSets,
      roles: rolesAfter,
      guardrails: bundle.guardrails.filter((g) => g.set !== set.id),
    });
    await db.delete(rolePermissionSets).where(eq(rolePermissionSets.permissionSetId, set.id));
    await db.update(permissionSets).set({ removedAt: new Date() }).where(eq(permissionSets.id, set.id));
    await recordAdminChange(db, {
      action: set.kind === "guardrail" ? "platform:guardrail:removed" : "platform:permission-set:removed",
      orgId,
      actor: auditActorOf(actor),
      source: sourceOf(actor),
      resourceType: set.kind === "guardrail" ? "platform::Guardrail" : "platform::PermissionSet",
      resourceId: set.id,
      before: { name: set.name, version: set.currentVersion },
    });
  });
}

/** App names for the screens' pickers. */
export async function appNames(db: CorePlatformDatabase, orgId: string) {
  return db
    .select({ id: apps.id, name: apps.name })
    .from(apps)
    .where(and(eq(apps.orgId, orgId), isNull(apps.removedAt)))
    .orderBy(apps.name);
}

export const listRoles = (access: Access, input?: { module?: string }) => listRolesAs(actorFor(access), input);
export const getRole = (access: Access, input: { id: string }) => getRoleAs(actorFor(access), input);
export const createRole = (access: Access, input: Parameters<typeof createRoleAs>[1]) =>
  createRoleAs(actorFor(access), input);
export const copyRole = (access: Access, input: { id: string; name: string }) => copyRoleAs(actorFor(access), input);
export const updateRole = (access: Access, input: Parameters<typeof updateRoleAs>[1]) =>
  updateRoleAs(actorFor(access), input);
export const removeRole = (access: Access, input: { id: string; confirmAssignments: number }) =>
  removeRoleAs(actorFor(access), input);
export const listPermissionSets = (access: Access, input?: { kind?: "role" | "guardrail" }) =>
  listPermissionSetsAs(actorFor(access), input);
export const getPermissionSet = (access: Access, input: { id: string; version?: number }) =>
  getPermissionSetAs(actorFor(access), input);
export const previewPermissionSet = (access: Access, input: PermissionSetDraft) =>
  previewPermissionSetAs(actorFor(access), input);
export const savePermissionSet = (access: Access, input: PermissionSetDraft & { baseVersion: number | null }) =>
  savePermissionSetAs(actorFor(access), input);
export const rollbackPermissionSet = (access: Access, input: { id: string; toVersion: number; baseVersion: number }) =>
  rollbackPermissionSetAs(actorFor(access), input);
export const removePermissionSet = (access: Access, input: { id: string }) =>
  removePermissionSetAs(actorFor(access), input);
