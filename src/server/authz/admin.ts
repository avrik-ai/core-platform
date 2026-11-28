/**
 * Authorization administration (contracts/server-authz.md, "Administration"): role assignments here, and roles and
 * permission sets in admin-sets.ts. Each function checks its platform:* action with Cedar first, so a denial is the
 * same not-found as a missing record, then the granting limit (FR-021a) and lockout (FR-027), and records the change
 * (FR-033). The operator CLI calls the same core functions as the installation.
 */
import "server-only";

import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";

import { newId } from "../../db/ids";
import type { CorePlatformDatabase } from "../../db/migrate";
import { roleAssignments, roles, serviceAccounts } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { permissionSets, permissionSetVersions, rolePermissionSets } from "../../db/schema/authz";
import { orgMembers, users } from "../../db/schema/identity";
import { teams } from "../../db/schema/teams";
import { CorePlatformAdminError } from "../auth/admin";
import { keysOf } from "../trust/verify";
import { type Access, accessContext, actorOf, decideOne, ensureReady } from "./access";
import { type AuditActor, recordAdminChange } from "./audit";
import type { ResourceRef } from "./declarations";
import { heldDenies, lockOrg, lockoutProblem, missingGrants } from "./grants";
import type { AuthzInternals } from "./internals";
import { type PermissionRule, ruleSchema } from "./rules";
import { type AuthzBundle, indexBundle, loadBundle, readVersions } from "./snapshot";

export type PrincipalRef = { type: "user" | "team" | "service_account"; id: string };

export type AssignmentSummary = {
  id: string;
  role: { id: string; name: string };
  principal: PrincipalRef & { label: string };
  app: { id: string; name: string } | null;
  createdAt: string;
};

/** Who is acting: an Access from a request, or the installation's operator through the CLI. */
export type AdminActor =
  | { kind: "access"; access: Access; internals: AuthzInternals }
  | { kind: "operator"; internals: AuthzInternals; orgId: string };

export const notFound = () => new CorePlatformAdminError("not-found", "Not found");

export function actorFor(access: Access): AdminActor {
  return { kind: "access", access, internals: accessContext(access).internals };
}

export function orgOf(actor: AdminActor): string {
  const orgId = actor.kind === "operator" ? actor.orgId : actor.access.identity.orgId;
  if (!orgId) throw notFound();
  return orgId;
}

export function auditActorOf(actor: AdminActor): AuditActor {
  return actor.kind === "operator" ? { type: "system", label: "core-platform CLI" } : actorOf(actor.access.identity);
}

export function sourceOf(actor: AdminActor): "console" | "cli" {
  return actor.kind === "operator" ? "cli" : "console";
}

/** Checks a platform:* action with Cedar (recorded like any decision). A denial is not found. */
export async function requireAllowed(
  actor: AdminActor,
  action: string,
  resource: ResourceRef = { type: "platform::Org" },
) {
  if (actor.kind === "operator") return;
  if (!(await actor.access.check(action, resource))) throw notFound();
}

/** Whether the caller may grant without the FR-021a limit. Not recorded: it only lifts a limit. */
export async function canGrantAnything(actor: AdminActor): Promise<boolean> {
  if (actor.kind === "operator") return true;
  const { scope } = accessContext(actor.access);
  const result = await decideOne(actor.internals, {
    identity: actor.access.identity,
    scope,
    action: "platform:role:grant-any",
    resource: { type: "platform::Org" },
  });
  return result.allowed;
}

/** The org's data, read fresh inside a transaction. */
export async function freshBundle(
  internals: AuthzInternals,
  tx: CorePlatformDatabase,
  orgId: string,
): Promise<AuthzBundle> {
  return loadBundle(tx, internals.definition, orgId, await readVersions(tx, orgId), undefined, {
    keys: await keysOf(internals.db),
  });
}

/** The current rules of every permission set a role includes. */
export async function rulesOfRole(db: CorePlatformDatabase, roleId: string): Promise<PermissionRule[]> {
  const rows = await db
    .select({ rules: permissionSetVersions.rules })
    .from(rolePermissionSets)
    .innerJoin(
      permissionSets,
      and(eq(permissionSets.id, rolePermissionSets.permissionSetId), isNull(permissionSets.removedAt)),
    )
    .innerJoin(
      permissionSetVersions,
      and(
        eq(permissionSetVersions.permissionSetId, permissionSets.id),
        eq(permissionSetVersions.version, permissionSets.currentVersion),
      ),
    )
    .where(eq(rolePermissionSets.roleId, roleId));
  return rows.flatMap((row) => (row.rules as unknown[]).map((rule) => ruleSchema.parse(rule)));
}

/** Refuses a grant beyond what the admin holds (FR-021a), naming what's missing. */
export async function checkGrants(
  actor: AdminActor,
  tx: CorePlatformDatabase,
  bundle: AuthzBundle,
  grants: { rules: PermissionRule[]; scope: string | null }[],
) {
  if (actor.kind === "operator" || (await canGrantAnything(actor))) return;
  const snapshot = indexBundle(bundle);
  const identity = actor.access.identity;
  const missing = missingGrants(actor.internals, snapshot, identity, grants, await heldDenies(tx, snapshot, identity));
  if (missing.length > 0) {
    throw new CorePlatformAdminError(
      "escalation",
      `You can't grant access you don't have yourself: ${missing.map((m) => `${m.action} (${m.scope})`).join(", ")}.`,
      { missing },
    );
  }
}

/**
 * Refuses lifting a Deny the admin couldn't grant past (FR-021a): taking a Deny rule away, by unassigning or removing
 * its role, taking its permission set out of a role, rewriting the set, or removing someone from a team that holds
 * it, gives what the rule withheld. So each Deny rule is checked as granting the same rule as an Allow, in the same
 * place. An admin the Deny applies to doesn't hold that, and can't lift it for themselves or anyone else.
 */
export async function checkLiftedDenies(
  actor: AdminActor,
  tx: CorePlatformDatabase,
  bundle: AuthzBundle,
  lifted: { rules: PermissionRule[]; scope: string | null }[],
) {
  const grants = lifted
    .map(({ rules, scope }) => ({
      rules: rules.filter((rule) => rule.effect === "deny").map((rule) => ({ ...rule, effect: "allow" as const })),
      scope,
    }))
    .filter((grant) => grant.rules.length > 0);
  if (grants.length > 0) await checkGrants(actor, tx, bundle, grants);
}

/**
 * Refuses giving out a role that a guardrail exempts, unless the admin may change exemptions (an owner-level
 * decision): whoever holds the role is past the guardrail, so giving it is the same decision as exempting them. For
 * every way of giving a role: assigning it, inviting with it, adding to a team that holds it, and a key for a service
 * account that holds it.
 */
export async function checkExemptRoles(actor: AdminActor, tx: CorePlatformDatabase, orgId: string, roleIds: string[]) {
  if (actor.kind === "operator" || roleIds.length === 0) return;
  const guardrails = await tx
    .select({ name: permissionSets.name, guardrail: permissionSetVersions.guardrail })
    .from(permissionSets)
    .innerJoin(
      permissionSetVersions,
      and(
        eq(permissionSetVersions.permissionSetId, permissionSets.id),
        eq(permissionSetVersions.version, permissionSets.currentVersion),
      ),
    )
    .where(
      and(eq(permissionSets.orgId, orgId), eq(permissionSets.kind, "guardrail"), isNull(permissionSets.removedAt)),
    );
  const exempting = guardrails.filter((row) => {
    const exempt = (row.guardrail as { exemptRoleIds?: unknown } | null)?.exemptRoleIds;
    return Array.isArray(exempt) && exempt.some((id) => roleIds.includes(String(id)));
  });
  if (exempting.length === 0) return;
  if (await actor.access.check("platform:guardrail:exempt", { type: "platform::Org" })) return;
  throw new CorePlatformAdminError(
    "escalation",
    `Only an Org Owner can give a role that a guardrail exempts: ${exempting.map((row) => row.name).join(", ")}.`,
    { missing: [{ action: "platform:guardrail:exempt", scope: "whole org" }] },
  );
}

/** Refuses a change that would lock the org out (FR-027). */
export function checkLockout(after: AuthzBundle) {
  const problem = lockoutProblem(after);
  if (problem) throw new CorePlatformAdminError("lockout", problem);
}

async function principalLabel(
  db: CorePlatformDatabase,
  orgId: string,
  principal: PrincipalRef,
): Promise<string | null> {
  if (principal.type === "user") {
    const [row] = await db
      .select({ email: users.email })
      .from(orgMembers)
      .innerJoin(users, eq(users.id, orgMembers.userId))
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, principal.id), isNull(users.removedAt)));
    return row?.email ?? null;
  }
  if (principal.type === "team") {
    const [row] = await db
      .select({ name: teams.name })
      .from(teams)
      .where(and(eq(teams.orgId, orgId), eq(teams.id, principal.id), isNull(teams.removedAt)));
    return row?.name ?? null;
  }
  const [row] = await db
    .select({ name: serviceAccounts.name })
    .from(serviceAccounts)
    .where(
      and(eq(serviceAccounts.orgId, orgId), eq(serviceAccounts.id, principal.id), isNull(serviceAccounts.removedAt)),
    );
  return row?.name ?? null;
}

async function appIn(db: CorePlatformDatabase, orgId: string, appId: string) {
  const [row] = await db
    .select({ id: apps.id, name: apps.name })
    .from(apps)
    .where(and(eq(apps.orgId, orgId), eq(apps.id, appId), isNull(apps.removedAt)));
  return row ?? null;
}

async function roleIn(db: CorePlatformDatabase, orgId: string, roleId: string) {
  const [row] = await db
    .select()
    .from(roles)
    .where(and(eq(roles.id, roleId), or(eq(roles.orgId, orgId), isNull(roles.orgId))));
  return row ?? null;
}

const isUuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);

/**
 * Gives one principal one role, for the whole org or one App (FR-006, FR-020a, FR-021a). `options.tx` runs it inside
 * the caller's transaction, as accepting an invitation does with the membership it creates (feature 005);
 * `options.details` adds to the audit record.
 */
export async function assignRoleAs(
  actor: AdminActor,
  input: { roleId: string; principal: PrincipalRef; appId: string | null },
  options: {
    tx?: CorePlatformDatabase;
    details?: Record<string, unknown>;
    /** Records someone else as the actor, for an assignment the platform makes on their behalf (an App's creator). */
    auditAs?: { actor: AuditActor; source: "console" | "cli" };
  } = {},
): Promise<AssignmentSummary> {
  const orgId = orgOf(actor);
  const { internals } = actor;
  if (!isUuid(input.roleId) || !isUuid(input.principal?.id) || (input.appId !== null && !isUuid(input.appId)))
    throw notFound();
  if (!["user", "team", "service_account"].includes(input.principal.type))
    throw new CorePlatformAdminError("invalid", "Choose a user, team or service account.");
  await requireAllowed(
    actor,
    "platform:role:assign",
    input.appId ? { type: "platform::App", id: input.appId } : { type: "platform::Org" },
  );
  await ensureReady(internals);
  const run = <T>(work: (db: CorePlatformDatabase) => Promise<T>): Promise<T> =>
    options.tx ? work(options.tx) : internals.db.transaction((tx) => work(tx as unknown as CorePlatformDatabase));
  return run(async (db) => {
    await lockOrg(db, orgId);
    const role = await roleIn(db, orgId, input.roleId);
    const label = await principalLabel(db, orgId, input.principal);
    const app = input.appId ? await appIn(db, orgId, input.appId) : null;
    if (!role || !label || (input.appId && !app)) throw notFound();
    if (input.principal.type === "service_account") {
      // An App's service account gets roles only in that App (feature 008, FR-001a); the database refuses it too.
      const [owner] = await db
        .select({ appId: serviceAccounts.appId })
        .from(serviceAccounts)
        .where(eq(serviceAccounts.id, input.principal.id));
      if (owner?.appId && owner.appId !== input.appId) {
        throw new CorePlatformAdminError(
          "invalid",
          `${label} belongs to one App, so it can only get roles in that App.`,
        );
      }
    }
    if (role.scope === "org" && input.appId)
      throw new CorePlatformAdminError("invalid", `${role.name} can only be assigned for the whole org.`);
    if (role.scope === "app_only" && !input.appId)
      throw new CorePlatformAdminError("invalid", `${role.name} can only be assigned for one App.`);
    const bundle = await freshBundle(internals, db, orgId);
    await checkGrants(actor, db, bundle, [{ rules: await rulesOfRole(db, role.id), scope: input.appId }]);
    await checkExemptRoles(actor, db, orgId, [role.id]);
    const id = newId();
    const inserted = await db
      .insert(roleAssignments)
      .values({
        id,
        orgId,
        roleId: role.id,
        principalType: input.principal.type,
        ...(input.principal.type === "user" ? { userId: input.principal.id } : {}),
        ...(input.principal.type === "team" ? { teamId: input.principal.id } : {}),
        ...(input.principal.type === "service_account" ? { serviceAccountId: input.principal.id } : {}),
        appId: input.appId,
      })
      .onConflictDoNothing()
      .returning();
    if (inserted.length === 0) throw new CorePlatformAdminError("taken", `${label} already has ${role.name} there.`);
    const summary: AssignmentSummary = {
      id,
      role: { id: role.id, name: role.name },
      principal: { ...input.principal, label },
      app: app ? { id: app.id, name: app.name } : null,
      createdAt: (inserted[0]?.createdAt ?? new Date()).toISOString(),
    };
    await recordAdminChange(db, {
      action: "platform:role:assigned",
      orgId,
      appId: input.appId,
      actor: options.auditAs?.actor ?? auditActorOf(actor),
      source: options.auditAs?.source ?? sourceOf(actor),
      resourceType: "platform::Role",
      resourceId: role.id,
      after: summary,
      ...(options.details ? { details: options.details } : {}),
    });
    return summary;
  });
}

/** Removes one assignment, unless it would lock the org out (FR-027). */
export async function unassignRoleAs(actor: AdminActor, input: { id: string }): Promise<void> {
  const orgId = orgOf(actor);
  const { internals } = actor;
  if (!isUuid(input.id)) throw notFound();
  const [existing] = await internals.db
    .select()
    .from(roleAssignments)
    .where(and(eq(roleAssignments.id, input.id), eq(roleAssignments.orgId, orgId)));
  if (!existing) {
    // Check the action anyway, so a missing assignment and a denied one look the same.
    await requireAllowed(actor, "platform:role:assign");
    throw notFound();
  }
  await requireAllowed(
    actor,
    "platform:role:assign",
    existing.appId ? { type: "platform::App", id: existing.appId } : { type: "platform::Org" },
  );
  await ensureReady(internals);
  await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    await lockOrg(db, orgId);
    const bundle = await freshBundle(internals, db, orgId);
    if (!bundle.assignments.some((assignment) => assignment.id === input.id)) throw notFound();
    await checkLiftedDenies(actor, db, bundle, [
      { rules: await rulesOfRole(db, existing.roleId), scope: existing.appId },
    ]);
    checkLockout({ ...bundle, assignments: bundle.assignments.filter((assignment) => assignment.id !== input.id) });
    await db.delete(roleAssignments).where(eq(roleAssignments.id, input.id));
    await recordAdminChange(db, {
      action: "platform:role:unassigned",
      orgId,
      appId: existing.appId,
      actor: auditActorOf(actor),
      source: sourceOf(actor),
      resourceType: "platform::Role",
      resourceId: existing.roleId,
      before: {
        id: existing.id,
        roleId: existing.roleId,
        principalType: existing.principalType,
        userId: existing.userId,
        teamId: existing.teamId,
        serviceAccountId: existing.serviceAccountId,
        appId: existing.appId,
      },
    });
  });
}

/**
 * An org's assignments, filtered, in creation order (FR-022): `limit` per page, 1 to 100, and 100 when it's left out.
 * The route's default is the API's 25 (feature 008, research R9).
 */
export async function listAssignmentsAs(
  actor: AdminActor,
  input: { roleId?: string; principal?: PrincipalRef; appId?: string; cursor?: string | null; limit?: number } = {},
): Promise<{ items: AssignmentSummary[]; next: string | null }> {
  const orgId = orgOf(actor);
  await requireAllowed(actor, "platform:role:read");
  const { db } = actor.internals;
  const filters = [eq(roleAssignments.orgId, orgId)];
  if (input.roleId && isUuid(input.roleId)) filters.push(eq(roleAssignments.roleId, input.roleId));
  if (input.appId && isUuid(input.appId)) filters.push(eq(roleAssignments.appId, input.appId));
  if (input.principal && isUuid(input.principal.id)) {
    const column =
      input.principal.type === "user"
        ? roleAssignments.userId
        : input.principal.type === "team"
          ? roleAssignments.teamId
          : roleAssignments.serviceAccountId;
    filters.push(eq(column, input.principal.id));
  }
  if (input.cursor && isUuid(input.cursor)) filters.push(gt(roleAssignments.id, input.cursor));
  const size = Math.min(Math.max(Math.floor(input.limit ?? 100), 1), 100) || 100;
  const rows = await db
    .select()
    .from(roleAssignments)
    .where(and(...filters))
    .orderBy(roleAssignments.id)
    .limit(size + 1);
  const page = rows.slice(0, size);
  const roleRows = page.length
    ? await db
        .select({ id: roles.id, name: roles.name })
        .from(roles)
        .where(inArray(roles.id, [...new Set(page.map((r) => r.roleId))]))
    : [];
  const appRows = page.some((r) => r.appId)
    ? await db
        .select({ id: apps.id, name: apps.name })
        .from(apps)
        .where(inArray(apps.id, [...new Set(page.flatMap((r) => (r.appId ? [r.appId] : [])))]))
    : [];
  const items: AssignmentSummary[] = [];
  for (const row of page) {
    const principal: PrincipalRef = row.userId
      ? { type: "user", id: row.userId }
      : row.teamId
        ? { type: "team", id: row.teamId }
        : { type: "service_account", id: row.serviceAccountId as string };
    items.push({
      id: row.id,
      role: { id: row.roleId, name: roleRows.find((r) => r.id === row.roleId)?.name ?? "" },
      principal: { ...principal, label: (await principalLabel(db, orgId, principal)) ?? principal.id },
      app: row.appId ? { id: row.appId, name: appRows.find((a) => a.id === row.appId)?.name ?? row.appId } : null,
      createdAt: row.createdAt.toISOString(),
    });
  }
  return { items, next: rows.length > size ? (page.at(-1)?.id ?? null) : null };
}

export const assignRole = (access: Access, input: Parameters<typeof assignRoleAs>[1]) =>
  assignRoleAs(actorFor(access), input);
export const unassignRole = (access: Access, input: { id: string }) => unassignRoleAs(actorFor(access), input);
export const listAssignments = (access: Access, input?: Parameters<typeof listAssignmentsAs>[1]) =>
  listAssignmentsAs(actorFor(access), input);
