/**
 * Service accounts (US1; FR-001 to FR-002, FR-009, FR-012, FR-013): the list, details and changes. Managing needs
 * platform:apikey:manage on the Org, or for a service account that belongs to an App, on that App (research R1, R2).
 */
import "server-only";

import { and, asc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import { newId } from "../../db/ids";
import type { CorePlatformDatabase } from "../../db/migrate";
import { apiKeys, roleAssignments, roles, serviceAccounts } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { MAX_SERVICE_ACCOUNTS_PER_ORG } from "../../db/schema/constants";
import { CorePlatformAdminError } from "../auth/admin";
import type { Access } from "../authz/access";
import { type AdminActor, actorFor } from "../authz/admin";
import { lockOrg } from "../authz/grants";
import { decodeCursor, encodeCursor, pageSize, parse, recordChange } from "../directory/common";
import {
  allowed,
  appRef,
  auditActor,
  baseOf,
  canSee,
  dbOf,
  descriptionInput,
  isUniqueViolation,
  isUuid,
  type KeySummary,
  keySummaries,
  limit,
  liveApp,
  liveOrg,
  nameInput,
  notFound,
  ORG,
  orgOfActor,
  type ServiceAccountRow,
  type ServiceAccountSummary,
  serviceAccountIn,
  serviceAccountSummaries,
  sourceOf,
  stale,
  taken,
  usable,
  type Visibility,
  visibilityOf,
} from "./common";

const listInput = z.object({
  search: z.string().trim().max(200).optional(),
  status: z.enum(["active", "disabled"]).optional(),
  appId: z.uuid("Choose an App from this org.").optional(),
  cursor: z.string().max(2000).nullable().optional(),
  limit: z.number().int().optional(),
});

export type ServiceAccountList = {
  items: ServiceAccountSummary[];
  next: string | null;
  /** Whether the caller may manage org-level service accounts, and create them. */
  canManageOrg: boolean;
};

export async function listServiceAccountsAs(
  actor: AdminActor,
  input: z.input<typeof listInput> = {},
): Promise<ServiceAccountList> {
  const orgId = orgOfActor(actor);
  const seen = await visibilityOf(actor, orgId);
  const data = parse(listInput, input);
  const db = dbOf(actor);
  if (data.appId && !seen.all && !seen.appIds.includes(data.appId)) throw notFound();
  const size = pageSize(data.limit);
  const after = decodeCursor<[string, string]>(data.cursor ?? null);
  const q = data.search?.replace(/[%_\\]/g, (match) => `\\${match}`);
  const rows = await db
    .select()
    .from(serviceAccounts)
    .where(
      and(
        eq(serviceAccounts.orgId, orgId),
        isNull(serviceAccounts.removedAt),
        seen.all ? undefined : inArray(serviceAccounts.appId, seen.appIds),
        data.appId ? eq(serviceAccounts.appId, data.appId) : undefined,
        data.status ? eq(serviceAccounts.status, data.status) : undefined,
        q ? or(ilike(serviceAccounts.name, `%${q}%`), ilike(serviceAccounts.description, `%${q}%`)) : undefined,
        after
          ? sql`(lower(${serviceAccounts.name}), ${serviceAccounts.id}::text) > (${String(after[0])}, ${String(after[1])})`
          : undefined,
      ),
    )
    .orderBy(sql`lower(${serviceAccounts.name})`, asc(serviceAccounts.id))
    .limit(size + 1);
  const page = rows.slice(0, size);
  const last = page.at(-1);
  return {
    items: await serviceAccountSummaries(db, page),
    next: rows.length > size && last ? encodeCursor([last.name.toLowerCase(), last.id]) : null,
    canManageOrg: seen.all,
  };
}

/**
 * A service account the caller may manage, or not found. Authorized before anything about it is read; pass `seen`
 * from an earlier call to reload it inside a transaction without checking again.
 */
export async function manageableServiceAccount(
  actor: AdminActor,
  db: CorePlatformDatabase,
  id: string,
  options: { lock?: boolean; seen?: Visibility } = {},
): Promise<{ orgId: string; account: ServiceAccountRow; seen: Visibility }> {
  const orgId = orgOfActor(actor);
  const seen = options.seen ?? (await visibilityOf(actor, orgId));
  const account = await serviceAccountIn(db, orgId, String(id), options.lock);
  if (!account || !canSee(seen, account)) throw notFound();
  return { orgId, account, seen };
}

/** One of the service account's role assignments, for the screen's Roles tab (removing it needs its id). */
export type ServiceAccountAssignment = {
  id: string;
  roleId: string;
  roleName: string;
  appId: string | null;
  appName: string | null;
};

export type ServiceAccountDetails = ServiceAccountSummary & {
  keys: KeySummary[];
  assignments: ServiceAccountAssignment[];
  canManage: boolean;
};

export async function getServiceAccountAs(actor: AdminActor, id: string): Promise<ServiceAccountDetails> {
  const db = dbOf(actor);
  const { account } = await manageableServiceAccount(actor, db, id);
  const [summary] = await serviceAccountSummaries(db, [account]);
  const keys = await keySummaries(db, eq(apiKeys.serviceAccountId, account.id));
  // Managers of App service accounts may not hold platform:role:read, so the assignments come with the details.
  const assignments = await db
    .select({
      id: roleAssignments.id,
      roleId: roleAssignments.roleId,
      roleName: roles.name,
      appId: roleAssignments.appId,
      appName: apps.name,
    })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .leftJoin(apps, eq(apps.id, roleAssignments.appId))
    .where(eq(roleAssignments.serviceAccountId, account.id))
    .orderBy(roles.name, apps.name, roleAssignments.id);
  return { ...(summary as ServiceAccountSummary), keys, assignments, canManage: true };
}

const createInput = z.object({
  name: nameInput,
  description: descriptionInput.nullable().optional(),
  appId: z.uuid("Choose an App from this org.").nullable().optional(),
});

/** Creates a service account for the org, or for one App (FR-001, FR-001a). It starts with no roles and no keys. */
export async function createServiceAccountAs(
  actor: AdminActor,
  input: z.input<typeof createInput>,
): Promise<ServiceAccountSummary> {
  const orgId = orgOfActor(actor);
  // Authorize before reading the rest of the input: the Org, or the App the service account will belong to.
  const requestedApp = typeof input?.appId === "string" && isUuid(input.appId) ? input.appId : null;
  if (!(await allowed(actor, ORG)) && !(requestedApp && (await allowed(actor, appRef(requestedApp))))) {
    throw notFound();
  }
  const data = parse(createInput, input);
  const db = dbOf(actor);
  if (!(await liveOrg(db, orgId))) throw notFound();
  const appId = data.appId ?? null;
  const app = appId ? await liveApp(db, orgId, appId) : null;
  if (appId && !app) throw notFound();
  try {
    return await db.transaction(async (tx) => {
      const t = tx as unknown as CorePlatformDatabase;
      await lockOrg(t, orgId);
      const [count] = await t
        .select({ count: sql<number>`count(*)::int` })
        .from(serviceAccounts)
        .where(and(eq(serviceAccounts.orgId, orgId), isNull(serviceAccounts.removedAt)));
      if (Number(count?.count ?? 0) >= MAX_SERVICE_ACCOUNTS_PER_ORG) {
        throw limit(
          `An org can have at most ${MAX_SERVICE_ACCOUNTS_PER_ORG} service accounts. Remove one you no longer use first.`,
        );
      }
      const [row] = await t
        .insert(serviceAccounts)
        .values({ id: newId(), orgId, name: data.name, description: data.description || null, appId })
        .returning();
      if (!row) throw new Error("The service account wasn't created.");
      const [summary] = await serviceAccountSummaries(t, [row]);
      await recordChange(t, {
        action: "platform:serviceaccount:created",
        orgId,
        appId,
        actor: auditActor(actor),
        source: sourceOf(actor),
        resourceType: "platform::ServiceAccount",
        resourceId: row.id,
        details: { after: { name: row.name, description: row.description, appId, appName: app?.name ?? null } },
      });
      return summary as ServiceAccountSummary;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw taken(`Another service account in this org is called ${data.name}.`);
    throw error;
  }
}

const updateInput = z.object({
  base: z.string().min(1, "Reload, then try again."),
  name: nameInput.optional(),
  description: descriptionInput.nullable().optional(),
});

/** Renames a service account or changes its description (FR-001). */
export async function updateServiceAccountAs(
  actor: AdminActor,
  id: string,
  input: z.input<typeof updateInput>,
): Promise<ServiceAccountSummary> {
  const db = dbOf(actor);
  const { seen } = await manageableServiceAccount(actor, db, id);
  const data = parse(updateInput, input);
  try {
    return await db.transaction(async (tx) => {
      const t = tx as unknown as CorePlatformDatabase;
      const { orgId, account } = await manageableServiceAccount(actor, t, id, { lock: true, seen });
      if (baseOf(account) !== data.base) throw stale();
      const changes = {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.description !== undefined ? { description: data.description || null } : {}),
      };
      const [row] = Object.keys(changes).length
        ? await t.update(serviceAccounts).set(changes).where(eq(serviceAccounts.id, account.id)).returning()
        : [account];
      if (!row) throw stale();
      await recordChange(t, {
        action: "platform:serviceaccount:updated",
        orgId,
        appId: account.appId,
        actor: auditActor(actor),
        source: sourceOf(actor),
        resourceType: "platform::ServiceAccount",
        resourceId: account.id,
        details: {
          before: { name: account.name, description: account.description },
          after: { name: row.name, description: row.description },
        },
      });
      const [summary] = await serviceAccountSummaries(t, [row]);
      return summary as ServiceAccountSummary;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw taken(`Another service account in this org is called ${data.name}.`);
    throw error;
  }
}

/**
 * Disables or enables a service account (FR-001, FR-008). Disabled, all its keys are refused from the next request;
 * enabled again, the keys that haven't expired or been revoked work again.
 */
export async function setServiceAccountStatusAs(
  actor: AdminActor,
  id: string,
  input: { status: "active" | "disabled" },
): Promise<ServiceAccountSummary> {
  const db = dbOf(actor);
  const { seen } = await manageableServiceAccount(actor, db, id);
  const { status } = parse(z.object({ status: z.enum(["active", "disabled"]) }), input);
  return db.transaction(async (tx) => {
    const t = tx as unknown as CorePlatformDatabase;
    const { orgId, account } = await manageableServiceAccount(actor, t, id, { lock: true, seen });
    let row = account;
    if (account.status !== status) {
      const [updated] = await t
        .update(serviceAccounts)
        .set({ status })
        .where(eq(serviceAccounts.id, account.id))
        .returning();
      if (!updated) throw stale();
      row = updated;
      await recordChange(t, {
        action: status === "disabled" ? "platform:serviceaccount:disabled" : "platform:serviceaccount:enabled",
        orgId,
        appId: account.appId,
        actor: auditActor(actor),
        source: sourceOf(actor),
        resourceType: "platform::ServiceAccount",
        resourceId: account.id,
        details: { name: account.name, before: { status: account.status }, after: { status } },
      });
    }
    const [summary] = await serviceAccountSummaries(t, [row]);
    return summary as ServiceAccountSummary;
  });
}

/**
 * Removes a service account (FR-009): it's marked removed, which revokes its keys and deletes its role assignments
 * (feature 002's trigger). `confirmKeys` must be the number of usable keys this revokes, as the screen showed it.
 */
export async function removeServiceAccountAs(
  actor: AdminActor,
  id: string,
  input: { confirmKeys: number },
): Promise<void> {
  const db = dbOf(actor);
  const { seen } = await manageableServiceAccount(actor, db, id);
  const { confirmKeys } = parse(
    z.object({ confirmKeys: z.number({ error: "Confirm how many keys this revokes." }).int().min(0) }),
    input,
  );
  await db.transaction(async (tx) => {
    const t = tx as unknown as CorePlatformDatabase;
    const { orgId, account } = await manageableServiceAccount(actor, t, id, { lock: true, seen });
    const [count] = await t
      .select({ count: sql<number>`count(*)::int` })
      .from(apiKeys)
      .where(and(eq(apiKeys.serviceAccountId, account.id), usable()));
    const keys = Number(count?.count ?? 0);
    if (keys !== confirmKeys) {
      throw new CorePlatformAdminError(
        "invalid",
        `Removing ${account.name} revokes ${keys} key${keys === 1 ? "" : "s"}. Confirm that number to remove it.`,
        { problems: [`Removing ${account.name} revokes ${keys} key${keys === 1 ? "" : "s"}.`], field: "confirmKeys" },
      );
    }
    await t.update(serviceAccounts).set({ removedAt: new Date() }).where(eq(serviceAccounts.id, account.id));
    await recordChange(t, {
      action: "platform:serviceaccount:removed",
      orgId,
      appId: account.appId,
      actor: auditActor(actor),
      source: sourceOf(actor),
      resourceType: "platform::ServiceAccount",
      resourceId: account.id,
      details: { name: account.name, appId: account.appId, keysRevoked: keys },
    });
  });
}

// The functions screens and products call, with the request's Access (contracts/server.md).

export const listServiceAccounts = (access: Access, input?: z.input<typeof listInput>) =>
  listServiceAccountsAs(actorFor(access), input);
export const getServiceAccount = (access: Access, id: string) => getServiceAccountAs(actorFor(access), id);
export const createServiceAccount = (access: Access, input: z.input<typeof createInput>) =>
  createServiceAccountAs(actorFor(access), input);
export const updateServiceAccount = (access: Access, id: string, input: z.input<typeof updateInput>) =>
  updateServiceAccountAs(actorFor(access), id, input);
export const setServiceAccountStatus = (access: Access, id: string, input: { status: "active" | "disabled" }) =>
  setServiceAccountStatusAs(actorFor(access), id, input);
export const removeServiceAccount = (access: Access, id: string, input: { confirmKeys: number }) =>
  removeServiceAccountAs(actorFor(access), id, input);
