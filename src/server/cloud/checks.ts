/**
 * Checking accounts (FR-009 to FR-011, research R6, R7): tests, scheduled checks, completion checks and refused uses
 * write a check, which can move an account between connected and error. A provider that can't be reached changes
 * nothing. Moving to error or back sends one email to the org's cloud admins.
 */
import "server-only";

import { and, asc, desc, eq, inArray, isNull, lt, notInArray, or, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { cloudAccounts } from "../../db/schema/apps";
import { type CloudCheckWarning, cloudAccountChecks } from "../../db/schema/cloud";
import { CLOUD_CHECK_HISTORY, CLOUD_CHECK_WARNINGS_LIMIT } from "../../db/schema/constants";
import { orgs } from "../../db/schema/identity";
import type { AuditActor } from "../authz/audit";
import { recordChange } from "../directory/common";
import { describeError } from "../shared/log-error";
import {
  type CloudAccountRow,
  type CloudCheck,
  type CloudCheckRow,
  connectionOf,
  modulesForAccount,
  permissionsOf,
  toCheck,
} from "./common";
import { sendStatusEmail } from "./emails";
import { type CloudInternals, cloudInternalsOf, inBackground } from "./internals";

export type CheckResult = {
  outcome: CloudCheckRow["outcome"];
  reachedAccount: string | null;
  reason: string | null;
  warnings: CloudCheckWarning[];
  durationMs: number;
};

const SYSTEM: AuditActor = { type: "system", label: "cloud account checks" };

/** Runs the provider's checks for an account through its current connection, without recording anything. */
export async function probe(internals: CloudInternals, account: CloudAccountRow): Promise<CheckResult> {
  const started = Date.now();
  const done = (result: Omit<CheckResult, "durationMs">): CheckResult => ({
    ...result,
    durationMs: Date.now() - started,
  });
  const provider = internals.provider;
  const connection = await connectionOf(internals.db, account);
  if (!provider || !connection?.roleRef) {
    return done({
      outcome: "unreachable",
      reachedAccount: null,
      reason: "This installation can't reach AWS accounts right now.",
      warnings: [],
    });
  }
  const verified = await provider.verify({
    roleArn: connection.roleRef,
    externalId: connection.roleExternalId,
    defaultRegion: account.defaultRegion,
  });
  if (verified.outcome !== "ok") {
    return done({ outcome: verified.outcome, reachedAccount: null, reason: verified.reason, warnings: [] });
  }
  if (verified.accountId !== account.externalId) {
    return done({
      outcome: "wrong_account",
      reachedAccount: verified.accountId,
      reason: `The role now reaches AWS account ${verified.accountId}, not ${account.externalId}.`,
      warnings: [],
    });
  }
  const modules = await modulesForAccount(internals, account);
  const missing = await provider.checkPermissions({
    roleArn: connection.roleRef,
    externalId: connection.roleExternalId,
    permissions: permissionsOf(modules),
  });
  const warnings = [...verified.warnings, ...missing].slice(0, CLOUD_CHECK_WARNINGS_LIMIT);
  return done({
    outcome: warnings.length > 0 ? "ok_with_warnings" : "ok",
    reachedAccount: verified.accountId,
    reason: null,
    warnings,
  });
}

/**
 * Records a check and applies its status change in one transaction, then sends the email the change calls for. Returns
 * the check. A disconnected account keeps its status.
 */
export async function recordCheck(
  internals: CloudInternals,
  accountId: string,
  result: CheckResult,
  input: { trigger: CloudCheckRow["trigger"]; checkedBy?: string | null; actor?: AuditActor },
): Promise<CloudCheck> {
  let email: { account: CloudAccountRow; kind: "failure" | "recovery" } | null = null;
  const check = await internals.db.transaction(async (tx) => {
    const db = tx as unknown as CorePlatformDatabase;
    const [account] = await db.select().from(cloudAccounts).where(eq(cloudAccounts.id, accountId)).for("update");
    if (!account) throw new Error("The cloud account disappeared during a check");
    const [row] = await db
      .insert(cloudAccountChecks)
      .values({
        orgId: account.orgId,
        accountId,
        trigger: input.trigger,
        outcome: result.outcome,
        reachedAccount: result.reachedAccount,
        reason: result.reason?.slice(0, 500) ?? null,
        warnings: result.warnings,
        durationMs: Math.max(0, Math.round(result.durationMs)),
        checkedBy: input.checkedBy ?? null,
      })
      .returning();
    if (!row) throw new Error("The check wasn't stored");
    await db.execute(sql`
      delete from ${cloudAccountChecks} where ${cloudAccountChecks.accountId} = ${accountId}
        and ${cloudAccountChecks.id} not in (
          select ${cloudAccountChecks.id} from ${cloudAccountChecks} where ${cloudAccountChecks.accountId} = ${accountId}
          order by ${cloudAccountChecks.createdAt} desc, ${cloudAccountChecks.id} desc limit ${CLOUD_CHECK_HISTORY})`);
    const failed = result.outcome === "refused" || result.outcome === "wrong_account";
    const passed = result.outcome === "ok" || result.outcome === "ok_with_warnings";
    const changes: Partial<typeof cloudAccounts.$inferInsert> = { lastCheckId: row.id };
    if (result.outcome !== "unreachable") changes.lastCheckedAt = row.createdAt;
    let transition: { from: string; to: string } | null = null;
    if (account.status !== "disconnected") {
      if (failed) {
        changes.statusReason = result.reason?.slice(0, 500) ?? null;
        if (account.status !== "error") {
          changes.status = "error";
          changes.failingSince = row.createdAt;
          transition = { from: account.status, to: "error" };
        }
      } else if (passed && account.status === "error") {
        changes.status = "connected";
        changes.statusReason = null;
        changes.failingSince = null;
        transition = { from: "error", to: "connected" };
      }
    }
    const [updated] = await db.update(cloudAccounts).set(changes).where(eq(cloudAccounts.id, accountId)).returning();
    if (transition && updated) {
      await recordChange(db, {
        action: "cloudaccount.status_changed",
        orgId: account.orgId,
        actor: input.actor ?? SYSTEM,
        resourceType: "platform::CloudAccount",
        resourceId: accountId,
        details: { ...transition, trigger: input.trigger, reason: result.reason },
      });
      email = { account: updated, kind: transition.to === "error" ? "failure" : "recovery" };
    }
    return row;
  });
  const pending = email as { account: CloudAccountRow; kind: "failure" | "recovery" } | null;
  if (pending) {
    await sendStatusEmail(internals, pending.account, pending.kind).catch((error) =>
      console.error("[core-platform] cloud account email failed", describeError(error)),
    );
  }
  return toCheck(check);
}

/** Probes an account and records the result. */
export async function runCheck(
  internals: CloudInternals,
  account: CloudAccountRow,
  input: { trigger: CloudCheckRow["trigger"]; checkedBy?: string | null; actor?: AuditActor },
): Promise<CloudCheck> {
  return recordCheck(internals, account.id, await probe(internals, account), input);
}

const DAY_MS = 86_400_000;

/** Accounts in live orgs, connected or failing, last checked before `before`, oldest first. */
async function dueAccounts(db: CorePlatformDatabase, before: Date, count: number, orgId?: string, skip: string[] = []) {
  return db
    .select({ account: cloudAccounts })
    .from(cloudAccounts)
    .innerJoin(orgs, and(eq(orgs.id, cloudAccounts.orgId), isNull(orgs.removedAt)))
    .where(
      and(
        inArray(cloudAccounts.status, ["connected", "error"]),
        or(isNull(cloudAccounts.lastCheckedAt), lt(cloudAccounts.lastCheckedAt, before)),
        orgId ? eq(cloudAccounts.orgId, orgId) : undefined,
        skip.length ? notInArray(cloudAccounts.id, skip) : undefined,
      ),
    )
    .orderBy(sql`${cloudAccounts.lastCheckedAt} asc nulls first`, asc(cloudAccounts.id))
    .limit(count)
    .then((rows) => rows.map((row) => row.account));
}

/**
 * Scheduled checks (FR-010): checks connected and erroring accounts last checked more than `olderThanHours` ago,
 * oldest first. Products call it daily from their scheduler (docs/cloud.md). It acts as the system.
 */
export async function checkCloudAccounts(
  cloud: object,
  input: { olderThanHours?: number | undefined; limit?: number | undefined; orgId?: string | undefined } = {},
): Promise<{ checked: number; failed: number; recovered: number; unreachable: number }> {
  const internals = cloudInternalsOf(cloud);
  const hours = Math.max(0, input.olderThanHours ?? 24);
  const due = await dueAccounts(
    internals.db,
    new Date(Date.now() - hours * 3_600_000),
    Math.min(Math.max(input.limit ?? 100, 1), 1000),
    input.orgId,
  );
  const counts = { checked: 0, failed: 0, recovered: 0, unreachable: 0 };
  for (const account of due) {
    const check = await runCheck(internals, account, { trigger: "scheduled" });
    counts.checked++;
    if (check.outcome === "unreachable") counts.unreachable++;
    else if (check.outcome === "refused" || check.outcome === "wrong_account") {
      if (account.status === "connected") counts.failed++;
    } else if (account.status === "error") counts.recovered++;
  }
  return counts;
}

/** Starts checks for up to `max` of the org's accounts not checked in a day, after the caller responds (research R6). */
export async function checkStale(internals: CloudInternals, orgId: string, max = 5) {
  if (!internals.provider) return;
  const due = await dueAccounts(internals.db, new Date(Date.now() - DAY_MS), max, orgId);
  for (const account of due) inBackground(internals, () => runCheck(internals, account, { trigger: "scheduled" }));
}

/** How many tests an account had in the last minute, for the rate limit. */
export async function recentTests(db: CorePlatformDatabase, accountId: string) {
  const rows = await db
    .select({ id: cloudAccountChecks.id })
    .from(cloudAccountChecks)
    .where(
      and(
        eq(cloudAccountChecks.accountId, accountId),
        eq(cloudAccountChecks.trigger, "test"),
        sql`${cloudAccountChecks.createdAt} > now() - interval '1 minute'`,
      ),
    )
    .orderBy(desc(cloudAccountChecks.createdAt));
  return rows.length;
}
