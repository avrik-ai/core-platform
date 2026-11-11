/**
 * Helpers shared by feature 006's server functions: summaries of accounts, connections and checks, input rules, the
 * live-org check, and which modules' permissions an account's checks cover.
 */
import "server-only";

import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { apps, type cloudAccounts } from "../../db/schema/apps";
import { type CloudCheckWarning, cloudAccountApps, cloudAccountChecks, cloudConnections } from "../../db/schema/cloud";
import { CLOUD_ALLOWED_REGIONS_LIMIT, CLOUD_REGION_PATTERN } from "../../db/schema/constants";
import { orgs, users } from "../../db/schema/identity";
import { CorePlatformAdminError } from "../auth/admin";
import type { Access } from "../authz/access";
import { actorFor, requireAllowed } from "../authz/admin";
import { entitledModules } from "../directory/modules";
import type { CloudInternals, CloudModule } from "./internals";
import { createHash } from "node:crypto";

export type CloudAccountRow = typeof cloudAccounts.$inferSelect;
export type CloudConnectionRow = typeof cloudConnections.$inferSelect;
export type CloudCheckRow = typeof cloudAccountChecks.$inferSelect;

export type CloudScope = { kind: "org" } | { kind: "apps"; apps: { id: string; name: string; removed: boolean }[] };

export type CloudCheck = {
  at: string;
  trigger: CloudCheckRow["trigger"];
  outcome: CloudCheckRow["outcome"];
  reachedAccountId: string | null;
  reason: string | null;
  warnings: CloudCheckWarning[];
};

export type CloudAccountSummary = {
  id: string;
  name: string;
  provider: "aws" | "azure" | "gcp";
  providerAccountId: string;
  scope: CloudScope;
  status: "connected" | "error" | "disconnected";
  statusReason: string | null;
  failingSince: string | null;
  defaultRegion: string | null;
  allowedRegions: string[];
  lastCheck: CloudCheck | null;
  lastUsedAt: string | null;
  connectedBy: { id: string; name: string } | null;
  connectedAt: string | null;
  simulated: boolean;
  /** Send back unchanged with a change (FR-029). */
  base: string;
};

export type CloudConnectionSummary = {
  id: string;
  name: string;
  provider: "aws";
  status: "pending" | "expired" | "completed" | "cancelled";
  expectedAccountId: string | null;
  scope: CloudScope;
  defaultRegion: string | null;
  allowedRegions: string[];
  expiresAt: string;
  lastError: { code: string; message: string; at: string } | null;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  /** Set when this connection reconnects an existing account. */
  accountId: string | null;
};

/** Managing needs platform:cloudaccount:manage for the whole org (FR-001a). */
export const requireManage = (access: Access) => requireAllowed(actorFor(access), "platform:cloudaccount:manage");

export const notFound = () => new CorePlatformAdminError("not-found", "Not found");
export const stale = () =>
  new CorePlatformAdminError("stale", "This changed since you opened it. Reload, then try again.");
export const invalid = (message: string) => new CorePlatformAdminError("invalid", message);
export const limit = (message: string) => new CorePlatformAdminError("limit", message);
export const taken = (message: string) => new CorePlatformAdminError("taken", message, { field: "name" });

export const isUniqueViolation = (error: unknown) =>
  (error as { code?: string; cause?: { code?: string } }).code === "23505" ||
  (error as { cause?: { code?: string } }).cause?.code === "23505";

export const nameInput = z.string().trim().min(1, "Enter a name.").max(200, "Use at most 200 characters.");
export const regionInput = z.string().regex(new RegExp(CLOUD_REGION_PATTERN), "Use a region name, such as eu-west-1.");
export const regionsInput = z
  .array(regionInput)
  .max(CLOUD_ALLOWED_REGIONS_LIMIT, `Allow at most ${CLOUD_ALLOWED_REGIONS_LIMIT} regions.`)
  .transform((regions) => [...new Set(regions)].sort());
export const scopeInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("org") }),
  z.object({
    kind: z.literal("apps"),
    appIds: z.array(z.uuid("Choose Apps from this org.")).min(1, "Choose at least one App.").max(100),
  }),
]);

export function checkRegions(defaultRegion: string | null, allowed: string[]) {
  if (defaultRegion && allowed.length > 0 && !allowed.includes(defaultRegion)) {
    throw invalid("The default region must be one of the allowed regions.");
  }
}

export const isExpired = (connection: CloudConnectionRow, now = Date.now()) =>
  connection.status === "pending" && connection.expiresAt.getTime() <= now;

export const toCheck = (row: CloudCheckRow): CloudCheck => ({
  at: row.createdAt.toISOString(),
  trigger: row.trigger,
  outcome: row.outcome,
  reachedAccountId: row.reachedAccount,
  reason: row.reason,
  warnings: row.warnings,
});

/** The org, unless it's removed or scheduled for deletion. */
export async function liveOrg(db: CorePlatformDatabase, orgId: string) {
  const [org] = await db
    .select()
    .from(orgs)
    .where(and(eq(orgs.id, orgId), isNull(orgs.removedAt)));
  return org;
}

/** The org's live Apps among these ids. */
export async function liveApps(db: CorePlatformDatabase, orgId: string, ids: string[]) {
  if (ids.length === 0) return [];
  return db
    .select({ id: apps.id, name: apps.name, enabledModules: apps.enabledModules })
    .from(apps)
    .where(and(eq(apps.orgId, orgId), inArray(apps.id, ids), isNull(apps.removedAt)));
}

/** Every live App in the org. */
export async function orgApps(db: CorePlatformDatabase, orgId: string) {
  return db
    .select({ id: apps.id, name: apps.name, enabledModules: apps.enabledModules })
    .from(apps)
    .where(and(eq(apps.orgId, orgId), isNull(apps.removedAt)));
}

/** The Apps linked to each account with scope 'apps', including removed ones (research R12). */
export async function linkedApps(db: CorePlatformDatabase, accountIds: string[]) {
  const byAccount = new Map<string, { id: string; name: string; removed: boolean }[]>();
  if (accountIds.length === 0) return byAccount;
  const rows = await db
    .select({ accountId: cloudAccountApps.accountId, id: apps.id, name: apps.name, removedAt: apps.removedAt })
    .from(cloudAccountApps)
    .innerJoin(apps, eq(apps.id, cloudAccountApps.appId))
    .where(inArray(cloudAccountApps.accountId, accountIds));
  for (const row of rows) {
    const list = byAccount.get(row.accountId) ?? [];
    list.push({ id: row.id, name: row.name, removed: row.removedAt !== null });
    byAccount.set(row.accountId, list);
  }
  for (const list of byAccount.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  return byAccount;
}

/**
 * The stale-edit token (FR-029): a fingerprint of what admins edit, so checks and uses, which update other columns,
 * don't make an open form stale.
 */
export function baseOf(account: CloudAccountRow, appIds: string[]): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        account.name,
        account.status,
        account.scope,
        account.defaultRegion,
        account.allowedRegions,
        [...appIds].sort(),
        account.connectedAt?.toISOString() ?? null,
      ]),
    )
    .digest("hex")
    .slice(0, 32);
}

/** Summaries for these accounts, with their Apps, latest check and who connected them. */
export async function summaries(db: CorePlatformDatabase, accounts: CloudAccountRow[]): Promise<CloudAccountSummary[]> {
  if (accounts.length === 0) return [];
  const ids = accounts.map((account) => account.id);
  const linked = await linkedApps(db, ids);
  const checkIds = accounts.map((account) => account.lastCheckId).filter((id): id is string => Boolean(id));
  const checks = checkIds.length
    ? await db.select().from(cloudAccountChecks).where(inArray(cloudAccountChecks.id, checkIds))
    : [];
  const checkById = new Map(checks.map((check) => [check.id, check]));
  const userIds = accounts.map((account) => account.connectedBy).filter((id): id is string => Boolean(id));
  const people = userIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  const personById = new Map(people.map((person) => [person.id, person]));
  return accounts.map((account) => {
    const check = account.lastCheckId ? checkById.get(account.lastCheckId) : undefined;
    return {
      id: account.id,
      name: account.name,
      provider: account.provider,
      providerAccountId: account.externalId,
      scope: account.scope === "org" ? { kind: "org" } : { kind: "apps", apps: linked.get(account.id) ?? [] },
      status: account.status === "pending" ? "error" : account.status,
      statusReason: account.statusReason,
      failingSince: account.failingSince?.toISOString() ?? null,
      defaultRegion: account.defaultRegion,
      allowedRegions: account.allowedRegions,
      lastCheck: check ? toCheck(check) : null,
      lastUsedAt: account.lastUsedAt?.toISOString() ?? null,
      connectedBy: account.connectedBy ? (personById.get(account.connectedBy) ?? null) : null,
      connectedAt: account.connectedAt?.toISOString() ?? null,
      simulated: account.simulated,
      base: baseOf(
        account,
        (linked.get(account.id) ?? []).map((app) => app.id),
      ),
    };
  });
}

export async function connectionSummaries(
  db: CorePlatformDatabase,
  rows: CloudConnectionRow[],
): Promise<CloudConnectionSummary[]> {
  if (rows.length === 0) return [];
  const appIds = [...new Set(rows.flatMap((row) => row.appIds))];
  const appRows = appIds.length
    ? await db
        .select({ id: apps.id, name: apps.name, removedAt: apps.removedAt })
        .from(apps)
        .where(inArray(apps.id, appIds))
    : [];
  const appById = new Map(appRows.map((app) => [app.id, app]));
  const creators = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, [...new Set(rows.map((row) => row.createdBy))]));
  const creatorById = new Map(creators.map((person) => [person.id, person]));
  const now = Date.now();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    provider: "aws" as const,
    status: isExpired(row, now) ? "expired" : row.status,
    expectedAccountId: row.expectedExternalId,
    scope:
      row.scope === "org"
        ? { kind: "org" as const }
        : {
            kind: "apps" as const,
            apps: row.appIds.map((id) => {
              const app = appById.get(id);
              return { id, name: app?.name ?? "Removed App", removed: !app || app.removedAt !== null };
            }),
          },
    defaultRegion: row.defaultRegion,
    allowedRegions: row.allowedRegions,
    expiresAt: row.expiresAt.toISOString(),
    lastError: row.lastError,
    createdBy: creatorById.get(row.createdBy) ?? null,
    createdAt: row.createdAt.toISOString(),
    accountId: row.accountId,
  }));
}

/** The connection an account's credential_ref points to. */
export async function connectionOf(db: CorePlatformDatabase, account: CloudAccountRow) {
  const id = account.credentialRef.startsWith("connection:") ? account.credentialRef.slice("connection:".length) : null;
  if (!id || !z.uuid().safeParse(id).success) return undefined;
  const [connection] = await db
    .select()
    .from(cloudConnections)
    .where(and(eq(cloudConnections.id, id), eq(cloudConnections.orgId, account.orgId)));
  return connection;
}

/** The newest checks for an account. */
export async function recentChecks(db: CorePlatformDatabase, accountId: string, count = 50) {
  return db
    .select()
    .from(cloudAccountChecks)
    .where(eq(cloudAccountChecks.accountId, accountId))
    .orderBy(desc(cloudAccountChecks.createdAt), desc(cloudAccountChecks.id))
    .limit(count);
}

/** The org's cloud modules that count for an org-wide account: those the org is entitled to (FR-009a, FR-023). */
export async function entitledCloudModules(internals: CloudInternals, orgId: string): Promise<CloudModule[]> {
  const entitled = await entitledModules(internals.db, internals.directory, orgId);
  return [...internals.modules.values()].filter((module) => entitled.has(module.id));
}

/**
 * Which modules' permissions checks cover (research R7): for Apps, the modules on in those live Apps; for the whole
 * org, the modules the org is entitled to.
 */
export async function modulesForScope(
  internals: CloudInternals,
  orgId: string,
  scope: "org" | "apps",
  appIds: string[],
): Promise<CloudModule[]> {
  if (scope === "org") return entitledCloudModules(internals, orgId);
  const on = new Set((await liveApps(internals.db, orgId, appIds)).flatMap((app) => app.enabledModules));
  return [...internals.modules.values()].filter((module) => on.has(module.id));
}

export async function modulesForAccount(internals: CloudInternals, account: CloudAccountRow): Promise<CloudModule[]> {
  if (account.scope === "org") return entitledCloudModules(internals, account.orgId);
  const rows = await internals.db
    .select({ appId: cloudAccountApps.appId })
    .from(cloudAccountApps)
    .where(eq(cloudAccountApps.accountId, account.id));
  return modulesForScope(
    internals,
    account.orgId,
    "apps",
    rows.map((row) => row.appId),
  );
}

export const permissionsOf = (modules: CloudModule[]) =>
  modules
    .map((module) => ({ module: module.id, actions: [...new Set(module.permissions.flatMap((p) => p.actions))] }))
    .filter((entry) => entry.actions.length > 0);

export const templateModulesOf = (modules: CloudModule[]) =>
  modules.map((module) => ({ id: module.id, label: module.label, permissions: module.permissions }));
