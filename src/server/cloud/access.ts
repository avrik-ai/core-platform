/**
 * Products using accounts (US3; FR-012 to FR-017, research R8, R9): a module asks for temporary access to an account
 * for one of its actions on its cloud account type. The platform authorizes the action on the account in the current
 * App, checks in SQL that the account is connected and available there, then returns short-lived AWS credentials,
 * reused from memory while at least 5 minutes remain. Every request is one audit record, without credentials.
 */
import "server-only";

import { and, eq, exists, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";

import { apps, cloudAccounts } from "../../db/schema/apps";
import { cloudAccountApps } from "../../db/schema/cloud";
import { orgs } from "../../db/schema/identity";
import { type Access, accessContext, actorOf, decideOne } from "../authz/access";
import { AuditWriteError, recordDecisions } from "../authz/audit";
import type { ResourceRef } from "../authz/declarations";
import { recordCheck } from "./checks";
import { type CloudAccountRow, connectionOf, invalid, notFound, regionsInput } from "./common";
import { CloudUnavailableError } from "./errors";
import { CACHE_LIMIT, type CachedAccess, type CloudInternals, type CloudModule, cloudOfAccess } from "./internals";
import { sessionName, sourceIdentityOf } from "./providers/aws-policies";

/** Reused while at least this much of it remains (research R9). */
const REUSE_MARGIN_MS = 5 * 60_000;

export type CloudTemporaryAccess = {
  provider: "aws";
  accountId: string;
  providerAccountId: string;
  /** null: not limited to regions. */
  regions: string[] | null;
  expiresAt: string;
  aws: { accessKeyId: string; secretAccessKey: string; sessionToken: string };
};

export type UsableCloudAccount = {
  id: string;
  name: string;
  provider: "aws";
  providerAccountId: string;
  defaultRegion: string | null;
  allowedRegions: string[];
  usable: boolean;
  simulated: boolean;
};

/** The current App: the request's, or the credential's. */
const currentApp = (access: Access) => accessContext(access).scope.appId ?? access.identity.appId ?? null;

function moduleFor(internals: CloudInternals, action: string): CloudModule | undefined {
  for (const module of internals.modules.values()) if (module.actions.has(action)) return module;
  return undefined;
}

const principalOf = (access: Access) =>
  access.identity.principal.type === "user"
    ? { type: "user" as const, id: access.identity.principal.userId }
    : { type: "service_account" as const, id: access.identity.principal.serviceAccountId };

/** Accounts connected or failing, in a live org, available to a live App (research R8). */
function availableIn(orgId: string, appId: string) {
  return and(
    eq(cloudAccounts.orgId, orgId),
    inArray(cloudAccounts.status, ["connected", "error"]),
    exists(sql`(select 1 from ${orgs} where ${orgs.id} = ${orgId} and ${orgs.removedAt} is null)`),
    exists(
      sql`(select 1 from ${apps} where ${apps.id} = ${appId} and ${apps.orgId} = ${orgId} and ${apps.removedAt} is null)`,
    ),
    or(
      eq(cloudAccounts.scope, "org"),
      exists(
        sql`(select 1 from ${cloudAccountApps} where ${cloudAccountApps.accountId} = ${cloudAccounts.id} and ${cloudAccountApps.appId} = ${appId})`,
      ),
    ),
  );
}

/** The accounts available in the current App that the caller may use for `action` (FR-013a). */
export async function usableCloudAccounts(access: Access, input: { action: string }): Promise<UsableCloudAccount[]> {
  const internals = cloudOfAccess(access);
  const orgId = access.identity.orgId;
  const appId = currentApp(access);
  const module = moduleFor(internals, String(input.action));
  if (!orgId || !appId || !module) throw notFound();
  if (!z.uuid().safeParse(appId).success) throw notFound();
  const rows = await internals.db
    .select()
    .from(cloudAccounts)
    .where(availableIn(orgId, appId))
    .orderBy(sql`lower(${cloudAccounts.name})`, cloudAccounts.id)
    .limit(500);
  const allowed = await access.filter(input.action, rows, (account) => ({
    type: module.cedarType,
    id: account.id,
    appId,
  }));
  return allowed.map((account) => ({
    id: account.id,
    name: account.name,
    provider: "aws" as const,
    providerAccountId: account.externalId,
    defaultRegion: account.defaultRegion,
    allowedRegions: account.allowedRegions,
    usable: account.status === "connected",
    simulated: account.simulated,
  }));
}

const accessInput = z.object({
  regions: regionsInput.optional(),
  durationSeconds: z
    .number()
    .int()
    .min(900, "Use at least 900 seconds.")
    .max(3600, "Use at most 3600 seconds.")
    .optional(),
});

/** Which regions a request gets: those asked for, else the default region, else every allowed region. */
function regionsFor(account: CloudAccountRow, asked: string[] | undefined): string[] | null | "refused" {
  const allowed = account.allowedRegions;
  if (asked && asked.length > 0) {
    if (allowed.length > 0 && asked.some((region) => !allowed.includes(region))) return "refused";
    return asked;
  }
  if (account.defaultRegion) return [account.defaultRegion];
  return allowed.length > 0 ? allowed : null;
}

/**
 * Temporary access to an account for one module action (FR-013, FR-014). Every authorization or availability refusal
 * is not found (FR-016); a provider that refuses or can't be reached after those pass is CloudUnavailableError.
 */
export async function cloudAccess(
  access: Access,
  input: {
    accountId: string;
    action: string;
    regions?: string[] | undefined;
    durationSeconds?: number | undefined;
  },
): Promise<CloudTemporaryAccess> {
  const internals = cloudOfAccess(access);
  const { identity } = access;
  const orgId = identity.orgId;
  if (!orgId) throw notFound();
  const appId = currentApp(access);
  const accountId = String(input.accountId ?? "");
  const action = String(input.action ?? "");
  const module = moduleFor(internals, action);
  const resource: ResourceRef | null = module && appId ? { type: module.cedarType, id: accountId, appId } : null;

  // One record per request, whatever the outcome (FR-017).
  const record = async (outcome: {
    allowed: boolean;
    policies: string[];
    reason?: string;
    regions?: string[] | null;
    expiresAt?: string;
  }) => {
    try {
      await recordDecisions(internals.db, [
        {
          orgId,
          appId,
          actor: actorOf(identity),
          source: accessContext(access).source,
          action: action.slice(0, 200) || "unknown",
          resourceType: module?.cedarType ?? null,
          resourceId: accountId.slice(0, 200) || null,
          allowed: outcome.allowed,
          policies: outcome.policies,
          details: {
            via: identity.via,
            purpose: "cloud account access",
            ...(outcome.regions !== undefined ? { regions: outcome.regions } : {}),
            ...(outcome.reason ? { reason: outcome.reason } : {}),
            ...(outcome.expiresAt ? { expiresAt: outcome.expiresAt } : {}),
          },
        },
      ]);
    } catch (error) {
      if (error instanceof AuditWriteError) {
        console.error("[core-platform] cloud access refused: the audit record couldn't be written");
        throw notFound();
      }
      throw error;
    }
  };
  const refuse = async (reason: string, policies: string[] = []): Promise<never> => {
    await record({ allowed: false, policies, reason });
    throw notFound();
  };

  if (!resource) return refuse(module ? "no current App" : "not a cloud account action");
  const decision = await decideOne(internals.authz, { identity, scope: accessContext(access).scope, action, resource });
  if (!decision.allowed) return refuse(decision.errors.join("; ") || "not allowed", decision.policies);

  const parsed = accessInput.safeParse({ regions: input.regions, durationSeconds: input.durationSeconds });
  if (!parsed.success) {
    await record({ allowed: false, policies: decision.policies, reason: "invalid request" });
    throw invalid(parsed.error.issues.map((issue) => issue.message).join("; "));
  }
  if (!z.uuid().safeParse(accountId).success || !z.uuid().safeParse(appId).success) {
    return refuse("unavailable", decision.policies);
  }
  const [account] = await internals.db
    .select()
    .from(cloudAccounts)
    .where(and(eq(cloudAccounts.id, accountId), availableIn(orgId, appId as string)));
  if (!account) return refuse("unavailable", decision.policies);
  const regions = regionsFor(account, parsed.data.regions);
  if (regions === "refused") return refuse("region not allowed", decision.policies);
  const connection = await connectionOf(internals.db, account);
  const provider = internals.provider;
  if (!connection?.roleRef || !provider) return refuse("unavailable", decision.policies);

  const principal = principalOf(access);
  const key = [
    account.id,
    connection.id,
    `${principal.type}:${principal.id}`,
    module?.id,
    (regions ?? []).join(","),
  ].join("|");
  const now = Date.now();
  let credentials: CachedAccess | undefined = internals.cache.get(key);
  if (!credentials || credentials.expiresAt.getTime() - now < REUSE_MARGIN_MS) {
    internals.cache.delete(key);
    const result = await provider.assume({
      roleArn: connection.roleRef,
      externalId: connection.roleExternalId,
      durationSeconds: parsed.data.durationSeconds ?? internals.accessDuration,
      regions,
      sessionName: sessionName(module?.id ?? "module", principal.id),
      sourceIdentity: sourceIdentityOf(principal),
    });
    if (result.outcome !== "ok") {
      await record({ allowed: true, policies: decision.policies, regions, reason: `provider ${result.outcome}` });
      if (result.outcome === "refused") {
        await recordCheck(
          internals,
          account.id,
          { outcome: "refused", reachedAccount: null, reason: result.reason, warnings: [], durationMs: 0 },
          { trigger: "use", actor: actorOf(identity) },
        );
      }
      throw new CloudUnavailableError(result.reason);
    }
    credentials = {
      accessKeyId: result.accessKeyId,
      secretAccessKey: result.secretAccessKey,
      sessionToken: result.sessionToken,
      expiresAt: result.expiresAt,
    };
    internals.cache.set(key, credentials);
    while (internals.cache.size > CACHE_LIMIT) {
      const oldest = internals.cache.keys().next().value;
      if (oldest === undefined) break;
      internals.cache.delete(oldest);
    }
  }
  const expiresAt = credentials.expiresAt.toISOString();
  await record({ allowed: true, policies: decision.policies, regions, expiresAt });
  await internals.db
    .update(cloudAccounts)
    .set({ lastUsedAt: new Date() })
    .where(
      and(
        eq(cloudAccounts.id, account.id),
        or(isNull(cloudAccounts.lastUsedAt), sql`${cloudAccounts.lastUsedAt} < now() - interval '1 minute'`),
      ),
    );
  return {
    provider: "aws",
    accountId: account.id,
    providerAccountId: account.externalId,
    regions,
    expiresAt,
    aws: {
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      sessionToken: credentials.sessionToken,
    },
  };
}
