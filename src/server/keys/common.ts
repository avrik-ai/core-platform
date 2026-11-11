/**
 * Helpers shared by feature 008's service account and key functions: who may manage which service accounts (research
 * R1), summaries, input rules and refusals. Every function takes feature 004's AdminActor, so the screens (an Access)
 * and the operator CLI (the installation) run the same code.
 */
import "server-only";

import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { apiKeys, roleAssignments, roles, serviceAccounts } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { KEY_EXPIRY_WARNING_DAYS, SERVICE_ACCOUNT_KEY_DAYS } from "../../db/schema/constants";
import { orgs } from "../../db/schema/identity";
import { apiKeyRefusals } from "../../db/schema/keys";
import { CorePlatformAdminError } from "../auth/admin";
import type { AdminActor } from "../authz/admin";
import type { AuditActor } from "../authz/audit";
import type { ResourceRef } from "../authz/declarations";
import { createHash } from "node:crypto";

export const MANAGE = "platform:apikey:manage";
export const ORG: ResourceRef = { type: "platform::Org" };
export const appRef = (id: string): ResourceRef => ({ type: "platform::App", id });

export type ServiceAccountRow = typeof serviceAccounts.$inferSelect;
export type KeyRow = typeof apiKeys.$inferSelect;

export type ServiceAccountSummary = {
  id: string;
  name: string;
  description: string | null;
  appId: string | null;
  appName: string | null;
  status: "active" | "disabled";
  roles: { roleName: string; appName: string | null }[];
  /** Keys that aren't revoked or expired, keys in overlap included. Removing it revokes this many (FR-009). */
  usableKeys: number;
  lastUsedAt: string | null;
  createdAt: string;
  /** Send back unchanged with an edit; a change since it was read is refused as stale. */
  base: string;
};

export type KeyStatus = "active" | "expiring" | "overlap" | "expired" | "revoked" | "unusable";

export type KeySummary = {
  id: string;
  name: string;
  prefix: string;
  appId: string | null;
  appName: string | null;
  status: KeyStatus;
  createdAt: string;
  createdBy: string | null;
  /** Null only for keys written before feature 008 without an expiry. */
  expiresAt: string | null;
  lastUsedAt: string | null;
  overlapEndsAt: string | null;
  refusedLast24h: number;
  lastRefusedHour: string | null;
};

export const notFound = () => new CorePlatformAdminError("not-found", "Not found");
export const stale = () =>
  new CorePlatformAdminError("stale", "This changed since you opened it. Reload, then try again.");
export const invalid = (message: string) => new CorePlatformAdminError("invalid", message, { problems: [message] });
export const limit = (message: string) => new CorePlatformAdminError("limit", message);
export const taken = (message: string) => new CorePlatformAdminError("taken", message, { field: "name" });

export const isUuid = (value: unknown): value is string => z.uuid().safeParse(value).success;

export const isUniqueViolation = (error: unknown) =>
  (error as { code?: string }).code === "23505" || (error as { cause?: { code?: string } }).cause?.code === "23505";

/** Feature 002's name rule: 1 to 200 characters after trimming, with no control characters. */
export const nameInput = z
  .string()
  .trim()
  .min(1, "Enter a name.")
  .max(200, "Use at most 200 characters.")
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is exactly "no control characters".
  .regex(/^[^\u0000-\u001f\u007f]*$/, "Use letters, numbers, spaces and punctuation only.");
export const descriptionInput = z.string().trim().max(1000, "Use at most 1,000 characters.");
export const daysInput = z.literal(SERVICE_ACCOUNT_KEY_DAYS, {
  error: `Choose a lifetime of ${SERVICE_ACCOUNT_KEY_DAYS.join(", ")} days.`,
});

export function orgOfActor(actor: AdminActor): string {
  const orgId = actor.kind === "operator" ? actor.orgId : actor.access.identity.orgId;
  if (!orgId) throw notFound();
  return orgId;
}

export const dbOf = (actor: AdminActor): CorePlatformDatabase => actor.internals.db;

/** A Cedar check, recorded like any decision; the operator may do anything. */
export async function allowed(actor: AdminActor, resource: ResourceRef): Promise<boolean> {
  if (actor.kind === "operator") return true;
  return actor.access.check(MANAGE, resource);
}

/** Who did it, for audit records and the key's creator. */
export function auditActor(actor: AdminActor): AuditActor {
  if (actor.kind === "operator") return { type: "system", label: "core-platform CLI" };
  const { principal } = actor.access.identity;
  return principal.type === "user"
    ? { type: "user", id: principal.userId, label: principal.email }
    : { type: "service_account", id: principal.serviceAccountId, label: principal.name };
}

export const sourceOf = (actor: AdminActor): "console" | "cli" => (actor.kind === "operator" ? "cli" : "console");

/** Which service accounts the caller may manage: all of the org's, or those that belong to some of its Apps. */
export type Visibility = { all: true } | { all: false; appIds: string[] };

/**
 * Feature 006's visibility pattern (research R1): the Org first, then the Apps where a held role could allow the
 * action, batch-checked as one audit record. Not found when there are none (constitution Principle II).
 */
export async function visibilityOf(actor: AdminActor, orgId: string): Promise<Visibility> {
  if (actor.kind === "operator") return { all: true };
  const { access } = actor;
  if (await access.check(MANAGE, ORG)) return { all: true };
  const holding = await access.appsAllowing(MANAGE);
  if (holding !== "all" && holding.length === 0) throw notFound();
  const candidates = (await liveApps(dbOf(actor), orgId)).filter(
    (app) => holding === "all" || holding.includes(app.id),
  );
  if (candidates.length === 0) throw notFound();
  const permitted = await access.filter(MANAGE, candidates, (app) => appRef(app.id));
  if (permitted.length === 0) throw notFound();
  return { all: false, appIds: permitted.map((app) => app.id) };
}

export const canSee = (seen: Visibility, account: { appId: string | null }) =>
  seen.all || (account.appId !== null && seen.appIds.includes(account.appId));

/** The org's live Apps. */
export async function liveApps(db: CorePlatformDatabase, orgId: string) {
  return db
    .select({ id: apps.id, name: apps.name })
    .from(apps)
    .where(and(eq(apps.orgId, orgId), isNull(apps.removedAt)));
}

export async function liveApp(db: CorePlatformDatabase, orgId: string, appId: string) {
  if (!isUuid(appId)) return undefined;
  const [app] = await db
    .select({ id: apps.id, name: apps.name })
    .from(apps)
    .where(and(eq(apps.id, appId), eq(apps.orgId, orgId), isNull(apps.removedAt)));
  return app;
}

export async function liveOrg(db: CorePlatformDatabase, orgId: string) {
  const [org] = await db
    .select({ id: orgs.id, name: orgs.name, slug: orgs.slug })
    .from(orgs)
    .where(and(eq(orgs.id, orgId), isNull(orgs.removedAt)));
  return org;
}

/** A current service account of the org, optionally locked for the rest of the transaction. */
export async function serviceAccountIn(db: CorePlatformDatabase, orgId: string, id: string, lock = false) {
  if (!isUuid(id)) return undefined;
  const query = db
    .select()
    .from(serviceAccounts)
    .where(and(eq(serviceAccounts.id, id), eq(serviceAccounts.orgId, orgId), isNull(serviceAccounts.removedAt)));
  const [row] = lock ? await query.for("update") : await query;
  return row;
}

/** The fingerprint of a service account's editable fields, for stale edits. */
export function baseOf(account: ServiceAccountRow): string {
  return createHash("sha256")
    .update(JSON.stringify([account.name, account.description, account.status]))
    .digest("hex")
    .slice(0, 32);
}

/** SQL for a usable key: not revoked and not expired. A rotated key in overlap counts until its overlap ends. */
export const usable = (): SQL =>
  sql`(${apiKeys.revokedAt} is null and (${apiKeys.expiresAt} is null or ${apiKeys.expiresAt} > now()))`;

export async function serviceAccountSummaries(
  db: CorePlatformDatabase,
  rows: ServiceAccountRow[],
): Promise<ServiceAccountSummary[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const appIds = [...new Set(rows.flatMap((row) => (row.appId ? [row.appId] : [])))];
  const appRows = appIds.length
    ? await db.select({ id: apps.id, name: apps.name }).from(apps).where(inArray(apps.id, appIds))
    : [];
  const roleRows = await db
    .select({ serviceAccountId: roleAssignments.serviceAccountId, roleName: roles.name, appName: apps.name })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .leftJoin(apps, eq(apps.id, roleAssignments.appId))
    .where(inArray(roleAssignments.serviceAccountId, ids))
    .orderBy(roles.name, apps.name);
  const keyRows = await db
    .select({
      serviceAccountId: apiKeys.serviceAccountId,
      usable: sql<number>`count(*) filter (where ${usable()})::int`,
      lastUsedAt: sql<string | null>`max(${apiKeys.lastUsedAt})`,
    })
    .from(apiKeys)
    .where(inArray(apiKeys.serviceAccountId, ids))
    .groupBy(apiKeys.serviceAccountId);
  return rows.map((row) => {
    const keys = keyRows.find((entry) => entry.serviceAccountId === row.id);
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      appId: row.appId,
      appName: appRows.find((app) => app.id === row.appId)?.name ?? null,
      status: row.status,
      roles: roleRows
        .filter((entry) => entry.serviceAccountId === row.id)
        .map((entry) => ({ roleName: entry.roleName, appName: entry.appName })),
      usableKeys: Number(keys?.usable ?? 0),
      lastUsedAt: keys?.lastUsedAt ? new Date(keys.lastUsedAt).toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      base: baseOf(row),
    };
  });
}

/** A key's status, derived in the query in research R4's order, with the database's clock. */
const statusSql = sql<KeyStatus>`case
  when ${apiKeys.revokedAt} is not null then 'revoked'
  when ${apiKeys.expiresAt} is not null and ${apiKeys.expiresAt} <= now() then 'expired'
  when ${apps.removedAt} is not null then 'unusable'
  when ${apiKeys.replacedById} is not null then 'overlap'
  when ${apiKeys.expiresAt} is not null and ${apiKeys.expiresAt} <= now() + make_interval(days => ${KEY_EXPIRY_WARNING_DAYS}) then 'expiring'
  else 'active' end`;

/** Summaries of a service account's keys matching `where`, newest first. */
export async function keySummaries(db: CorePlatformDatabase, where: SQL | undefined, max = 100): Promise<KeySummary[]> {
  const rows = await db
    .select({
      key: apiKeys,
      appName: apps.name,
      status: statusSql,
      refused: sql<number>`coalesce((select sum(${apiKeyRefusals.count}) from ${apiKeyRefusals}
        where ${apiKeyRefusals.keyId} = ${apiKeys.id} and ${apiKeyRefusals.hour} > now() - interval '24 hours'), 0)::int`,
      lastRefusedHour: sql<string | null>`(select max(${apiKeyRefusals.hour}) from ${apiKeyRefusals}
        where ${apiKeyRefusals.keyId} = ${apiKeys.id})`,
    })
    .from(apiKeys)
    .leftJoin(apps, eq(apps.id, apiKeys.appId))
    .where(and(sql`${apiKeys.serviceAccountId} is not null`, where))
    .orderBy(sql`${apiKeys.createdAt} desc`, apiKeys.id)
    .limit(max);
  return rows.map(({ key, appName, status, refused, lastRefusedHour }) => ({
    id: key.id,
    name: key.name,
    prefix: key.keyPrefix,
    appId: key.appId,
    appName: appName ?? null,
    status,
    createdAt: key.createdAt.toISOString(),
    createdBy: key.createdByLabel,
    expiresAt: key.expiresAt?.toISOString() ?? null,
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    overlapEndsAt: key.replacedById && !key.revokedAt ? (key.expiresAt?.toISOString() ?? null) : null,
    refusedLast24h: Number(refused),
    lastRefusedHour: lastRefusedHour ? new Date(lastRefusedHour).toISOString() : null,
  }));
}

export async function keySummary(db: CorePlatformDatabase, keyId: string): Promise<KeySummary> {
  const [summary] = await keySummaries(db, eq(apiKeys.id, keyId), 1);
  if (!summary) throw notFound();
  return summary;
}
