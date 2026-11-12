/**
 * Cloud accounts (US2, US4; FR-008, FR-009, FR-018, FR-019, FR-021): the list and details, tests, changes and
 * disconnecting. Viewing needs platform:cloudaccount:read for the org or for an App the account is available to;
 * changing needs platform:cloudaccount:manage for the whole org (FR-001a, research R11).
 */
import "server-only";

import { and, asc, eq, exists, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { cloudAccounts } from "../../db/schema/apps";
import { cloudAccountApps, cloudConnections } from "../../db/schema/cloud";
import { CLOUD_TEST_RATE } from "../../db/schema/constants";
import type { Access } from "../authz/access";
import { lockOrg } from "../authz/grants";
import { actorOfIdentity, decodeCursor, encodeCursor, pageSize, parse, recordChange } from "../directory/common";
import { checkStale, recentTests, runCheck } from "./checks";
import {
  baseOf,
  type CloudAccountRow,
  type CloudAccountSummary,
  type CloudCheck,
  type CloudConnectionSummary,
  checkRegions,
  connectionOf,
  connectionSummaries,
  invalid,
  isUniqueViolation,
  limit,
  liveApps,
  liveOrg,
  nameInput,
  notFound,
  orgApps,
  recentChecks,
  regionInput,
  regionsInput,
  requireManage,
  scopeInput,
  stale,
  summaries,
  taken,
  toCheck,
} from "./common";
import { cloudOfAccess } from "./internals";

const READ = "platform:cloudaccount:read";
const MANAGE = "platform:cloudaccount:manage";

const orgOf = (access: Access) => {
  const orgId = access.identity.orgId;
  if (!orgId) throw notFound();
  return orgId;
};

/**
 * Which accounts the caller may see: every account for an org-wide reader, or those available to the Apps where the
 * caller may read cloud accounts. Not found when there are none (constitution Principle II).
 */
async function visibility(access: Access, orgId: string): Promise<{ all: true } | { all: false; appIds: string[] }> {
  if (await access.check(READ, { type: "platform::Org" })) return { all: true };
  const holding = await access.appsAllowing(READ);
  if (holding !== "all" && holding.length === 0) throw notFound();
  const internals = cloudOfAccess(access);
  const candidates = (await orgApps(internals.db, orgId)).filter(
    (app) => holding === "all" || holding.includes(app.id),
  );
  const allowed = await access.filter(READ, candidates, (app) => ({ type: "platform::App", id: app.id }));
  if (allowed.length === 0) throw notFound();
  return { all: false, appIds: allowed.map((app) => app.id) };
}

/** SQL for "available to one of these Apps": org-wide, or linked to one of them. */
const availableTo = (appIds: string[]) =>
  or(
    eq(cloudAccounts.scope, "org"),
    exists(
      sql`(select 1 from ${cloudAccountApps} where ${cloudAccountApps.accountId} = ${cloudAccounts.id} and ${inArray(cloudAccountApps.appId, appIds)})`,
    ),
  );

const listInput = z.object({
  q: z.string().trim().max(200).optional(),
  provider: z.enum(["aws", "azure", "gcp"]).optional(),
  status: z.enum(["connected", "error", "disconnected", "pending", "expired"]).optional(),
  appId: z.uuid().optional(),
  cursor: z.string().nullable().optional(),
  limit: z.number().int().optional(),
});

export type CloudAccountList = {
  items: CloudAccountSummary[];
  /** Unfinished connections, on the first page, for org-wide readers. */
  pending: CloudConnectionSummary[];
  next: string | null;
  /** Whether the caller may connect, test, change and disconnect accounts. */
  canManage: boolean;
};

/** The accounts the caller may see (FR-008), searchable, filtered and paged without totals. */
export async function listCloudAccounts(
  access: Access,
  input: z.input<typeof listInput> = {},
): Promise<CloudAccountList> {
  const internals = cloudOfAccess(access);
  const orgId = orgOf(access);
  const seen = await visibility(access, orgId);
  const data = parse(listInput, input);
  const canManage = await access.check(MANAGE, { type: "platform::Org" });
  const size = pageSize(data.limit);
  const after = decodeCursor<[string, string]>(data.cursor ?? null);
  const q = data.q?.replace(/[%_\\]/g, (match) => `\\${match}`);
  const wantsAccounts = data.status !== "pending" && data.status !== "expired";
  const appFilter = data.appId ? [data.appId] : null;
  const rows: CloudAccountRow[] = wantsAccounts
    ? await internals.db
        .select()
        .from(cloudAccounts)
        .where(
          and(
            eq(cloudAccounts.orgId, orgId),
            seen.all ? undefined : availableTo(seen.appIds),
            appFilter ? availableTo(appFilter) : undefined,
            q ? or(ilike(cloudAccounts.name, `%${q}%`), ilike(cloudAccounts.externalId, `%${q}%`)) : undefined,
            data.provider ? eq(cloudAccounts.provider, data.provider) : undefined,
            data.status && data.status !== "pending" && data.status !== "expired"
              ? eq(cloudAccounts.status, data.status)
              : undefined,
            after
              ? sql`(lower(${cloudAccounts.name}), ${cloudAccounts.id}::text) > (${after[0]}, ${after[1]})`
              : undefined,
          ),
        )
        .orderBy(sql`lower(${cloudAccounts.name})`, asc(cloudAccounts.id))
        .limit(size + 1)
    : [];
  const page = rows.slice(0, size);
  const last = page.at(-1);
  let pending: CloudConnectionSummary[] = [];
  if (seen.all && !after && (!data.status || data.status === "pending" || data.status === "expired")) {
    const connections = await internals.db
      .select()
      .from(cloudConnections)
      .where(
        and(
          eq(cloudConnections.orgId, orgId),
          eq(cloudConnections.status, "pending"),
          q ? ilike(cloudConnections.name, `%${q}%`) : undefined,
        ),
      )
      .orderBy(asc(cloudConnections.createdAt))
      .limit(100);
    pending = (await connectionSummaries(internals.db, connections)).filter(
      (connection) =>
        (!data.status || connection.status === data.status) &&
        (!data.appId || connection.scope.kind === "org" || connection.scope.apps.some((app) => app.id === data.appId)),
    );
  }
  // Once per list, not per page: a screen that reads every page would start each round of checks again (code review
  // 2026-11-11, P1 #17).
  if (!data.cursor) await checkStale(internals, orgId);
  return {
    items: await summaries(internals.db, page),
    pending,
    next: rows.length > size && last ? encodeCursor([last.name.toLowerCase(), last.id]) : null,
    canManage,
  };
}

async function accountIn(db: CorePlatformDatabase, orgId: string, id: string, lock = false) {
  if (!z.uuid().safeParse(id).success) return undefined;
  const query = db
    .select()
    .from(cloudAccounts)
    .where(and(eq(cloudAccounts.id, id), eq(cloudAccounts.orgId, orgId)));
  const [row] = lock ? await query.for("update") : await query;
  return row;
}

async function currentBase(db: CorePlatformDatabase, account: CloudAccountRow) {
  const links = await db
    .select({ appId: cloudAccountApps.appId })
    .from(cloudAccountApps)
    .where(eq(cloudAccountApps.accountId, account.id));
  return baseOf(
    account,
    links.map((link) => link.appId),
  );
}

/** Whether an account is available to one of these Apps, for App-level readers. */
async function availableToAny(db: CorePlatformDatabase, account: CloudAccountRow, appIds: string[]) {
  if (account.scope === "org") return appIds.length > 0;
  const links = await db
    .select({ appId: cloudAccountApps.appId })
    .from(cloudAccountApps)
    .where(and(eq(cloudAccountApps.accountId, account.id), inArray(cloudAccountApps.appId, appIds)));
  return links.length > 0;
}

export type CloudAccountDetails = CloudAccountSummary & {
  checks: CloudCheck[];
  connections: CloudConnectionSummary[];
  /** The current connection's external ID and role ARN, for managers only (FR-006). */
  externalId: string | null;
  roleArn: string | null;
  canManage: boolean;
};

export async function getCloudAccount(access: Access, input: { accountId: string }): Promise<CloudAccountDetails> {
  const internals = cloudOfAccess(access);
  const orgId = orgOf(access);
  const seen = await visibility(access, orgId);
  const account = await accountIn(internals.db, orgId, String(input.accountId));
  if (!account) throw notFound();
  if (!seen.all && !(await availableToAny(internals.db, account, seen.appIds))) throw notFound();
  const canManage = await access.check(MANAGE, { type: "platform::Org" });
  const [summary] = await summaries(internals.db, [account]);
  const checks = (await recentChecks(internals.db, account.id)).map(toCheck);
  const connections = await internals.db
    .select()
    .from(cloudConnections)
    .where(and(eq(cloudConnections.accountId, account.id), eq(cloudConnections.orgId, orgId)))
    .orderBy(sql`${cloudConnections.createdAt} desc`);
  const current = canManage ? await connectionOf(internals.db, account) : undefined;
  return {
    ...(summary as CloudAccountSummary),
    checks,
    connections: await connectionSummaries(internals.db, connections),
    externalId: current?.roleExternalId ?? null,
    roleArn: current?.roleRef ?? null,
    canManage,
  };
}

/** Tests an account now (FR-009, FR-009a): at most 10 a minute. */
export async function testCloudAccount(access: Access, input: { accountId: string }): Promise<CloudCheck> {
  await requireManage(access);
  const internals = cloudOfAccess(access);
  const orgId = orgOf(access);
  if (!(await liveOrg(internals.db, orgId))) throw notFound();
  const account = await accountIn(internals.db, orgId, String(input.accountId));
  if (!account) throw notFound();
  if (account.status === "disconnected") throw invalid("A disconnected account can't be tested. Reconnect it first.");
  if ((await recentTests(internals.db, account.id)) >= CLOUD_TEST_RATE) {
    throw limit(`An account can be tested at most ${CLOUD_TEST_RATE} times a minute. Wait a moment, then try again.`);
  }
  const actor = actorOfIdentity(access.identity);
  const check = await runCheck(internals, account, {
    trigger: "test",
    checkedBy: access.identity.principal.type === "user" ? access.identity.principal.userId : null,
    actor,
  });
  await recordChange(internals.db, {
    action: "cloudaccount.tested",
    orgId,
    actor,
    resourceType: "platform::CloudAccount",
    resourceId: account.id,
    details: { outcome: check.outcome, warnings: check.warnings.length },
  });
  return check;
}

const updateInput = z.object({
  accountId: z.string(),
  base: z.string(),
  name: nameInput.optional(),
  scope: scopeInput.optional(),
  defaultRegion: regionInput.nullable().optional(),
  allowedRegions: regionsInput.optional(),
});

/** Renames an account, changes its Apps or regions (FR-018, FR-014a, FR-021). Effective on the next request. */
export async function updateCloudAccount(
  access: Access,
  input: z.input<typeof updateInput>,
): Promise<CloudAccountSummary> {
  await requireManage(access);
  const internals = cloudOfAccess(access);
  const orgId = orgOf(access);
  const data = parse(updateInput, input);
  if (!(await liveOrg(internals.db, orgId))) throw notFound();
  try {
    const updated = await internals.db.transaction(async (tx) => {
      const db = tx as unknown as CorePlatformDatabase;
      await lockOrg(db, orgId);
      const account = await accountIn(db, orgId, data.accountId, true);
      if (!account) throw notFound();
      if ((await currentBase(db, account)) !== data.base) throw stale();
      if (account.status === "disconnected") throw invalid("Reconnect this account before changing it.");
      const defaultRegion = data.defaultRegion === undefined ? account.defaultRegion : data.defaultRegion;
      const allowedRegions = data.allowedRegions ?? account.allowedRegions;
      checkRegions(defaultRegion, allowedRegions);
      const before = await summaries(db, [account]);
      let appIds: string[] | null = null;
      if (data.scope?.kind === "apps") {
        appIds = [...new Set(data.scope.appIds)];
        if ((await liveApps(db, orgId, appIds)).length !== appIds.length) throw invalid("Choose Apps from this org.");
      }
      const changes = {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.scope ? { scope: data.scope.kind } : {}),
        defaultRegion,
        allowedRegions,
      };
      const [row] = await db.update(cloudAccounts).set(changes).where(eq(cloudAccounts.id, account.id)).returning();
      if (!row) throw stale();
      if (data.scope) {
        await db.delete(cloudAccountApps).where(eq(cloudAccountApps.accountId, account.id));
        if (appIds?.length) {
          await db.insert(cloudAccountApps).values(appIds.map((appId) => ({ accountId: account.id, appId, orgId })));
        }
      }
      const [after] = await summaries(db, [row]);
      const shape = (summary: CloudAccountSummary | undefined) => ({
        name: summary?.name,
        scope:
          summary?.scope.kind === "apps" ? { kind: "apps", apps: summary.scope.apps.map((a) => a.id) } : summary?.scope,
        defaultRegion: summary?.defaultRegion,
        allowedRegions: summary?.allowedRegions,
      });
      await recordChange(db, {
        action: "cloudaccount.updated",
        orgId,
        actor: actorOfIdentity(access.identity),
        resourceType: "platform::CloudAccount",
        resourceId: account.id,
        details: { before: shape(before[0]), after: shape(after) },
      });
      return after as CloudAccountSummary;
    });
    dropCached(cloudOfAccess(access), updated.id);
    return updated;
  } catch (error) {
    if (isUniqueViolation(error)) throw taken(`Another cloud account in this org is called ${data.name}.`);
    throw error;
  }
}

/** Disconnects an account after its name is confirmed (FR-019): new access stops on the next request. */
export async function disconnectCloudAccount(
  access: Access,
  input: { accountId: string; base: string; confirmName: string },
): Promise<CloudAccountSummary> {
  await requireManage(access);
  const internals = cloudOfAccess(access);
  const orgId = orgOf(access);
  if (access.identity.principal.type !== "user") throw notFound();
  const userId = access.identity.principal.userId;
  if (!(await liveOrg(internals.db, orgId))) throw notFound();
  const summary = await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    const account = await accountIn(db, orgId, String(input.accountId), true);
    if (!account) throw notFound();
    if (account.status === "disconnected") throw invalid("This account is already disconnected.");
    if (String(input.confirmName ?? "").trim() !== account.name) {
      throw invalid("Type the account's name exactly to disconnect it.");
    }
    if ((await currentBase(db, account)) !== String(input.base)) throw stale();
    const [row] = await db
      .update(cloudAccounts)
      .set({ status: "disconnected", disconnectedAt: new Date(), disconnectedBy: userId, statusReason: null })
      .where(eq(cloudAccounts.id, account.id))
      .returning();
    if (!row) throw stale();
    await recordChange(db, {
      action: "cloudaccount.disconnected",
      orgId,
      actor: actorOfIdentity(access.identity),
      resourceType: "platform::CloudAccount",
      resourceId: account.id,
      details: { name: account.name, providerAccount: account.externalId },
    });
    const [result] = await summaries(db, [row]);
    return result as CloudAccountSummary;
  });
  dropCached(internals, summary.id);
  return summary;
}

/** Forgets reused access for an account. Authorization runs before every reuse anyway; this just frees it sooner. */
function dropCached(internals: ReturnType<typeof cloudOfAccess>, accountId: string) {
  for (const key of internals.cache.keys()) if (key.startsWith(`${accountId}|`)) internals.cache.delete(key);
}
