/**
 * Audit retention (feature 008, US6; FR-021, FR-022, FR-022a; research R11). Each org keeps its records 1, 2, 3 or 7
 * years, or forever, and the installation does the same for its own records. A daily run removes older records in
 * batches, each transaction opening the database's retention path, which still refuses anything younger than a year.
 * Each org's removal is recorded with its count and time range.
 */
import "server-only";

import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, type SQL, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import type { AUDIT_RETENTION_DAYS } from "../../db/schema/constants";
import { orgs } from "../../db/schema/identity";
import { installationSettings } from "../../db/schema/keys";
import type { Access } from "../authz/access";
import type { AuditActor } from "../authz/audit";
import { notFound } from "../directory/common";
import type { CorePlatformAudit } from "./create-audit";
import { auditInternalsOf } from "./internals";
import { readContextOf, scopeOf } from "./records";
import { recordAuditEvent, SYSTEM_ACTOR } from "./write";

const DAY = 86_400_000;

export type AuditRetention = {
  /** 365, 730, 1095 or 2555; null keeps records forever. */
  days: (typeof AUDIT_RETENTION_DAYS)[number] | null;
  /** When the next daily run is due, a day after the last; null when records are kept forever or no run has happened. */
  nextRunAfter: string | null;
};

/** The last run's time: every run writes one installation-level record. */
async function lastRun(db: CorePlatformDatabase): Promise<Date | null> {
  const [row] = await db
    .select({ at: auditLog.at })
    .from(auditLog)
    .where(and(isNull(auditLog.orgId), eq(auditLog.action, "platform:audit:retention-applied")))
    .orderBy(desc(auditLog.at))
    .limit(1);
  return row?.at ?? null;
}

/** The org's retention, for people who manage its settings or read its audit log. */
export async function getAuditRetention(access: Access): Promise<AuditRetention> {
  const orgId = access.identity.orgId;
  if (!orgId) throw notFound();
  if (!(await access.check("platform:settings:manage", { type: "platform::Org" }))) await scopeOf(access);
  const { db } = readContextOf(access);
  const [org] = await db.select({ days: orgs.auditRetentionDays }).from(orgs).where(eq(orgs.id, orgId));
  if (!org) throw notFound();
  const days = org.days as AuditRetention["days"];
  if (days === null) return { days, nextRunAfter: null };
  const last = await lastRun(db);
  return { days, nextRunAfter: last ? new Date(last.getTime() + DAY).toISOString() : null };
}

export type RetentionOptions = {
  /** Records removed per transaction. */
  batch: number;
  /** At most this many records removed in this run. */
  limit?: number | undefined;
  /** For tests: a cutoff in days for every org and the installation, to prove the database's 1-year floor. */
  forceCutoffDays?: number | null | undefined;
  source: string;
};

type Removal = { count: number; from: Date | null; to: Date | null };

/** Removes one scope's records older than the cutoff, oldest first, in batches. */
async function removeOlder(
  db: CorePlatformDatabase,
  scope: SQL,
  cutoff: Date,
  options: { batch: number; remaining: number },
): Promise<Removal> {
  const removal: Removal = { count: 0, from: null, to: null };
  while (removal.count < options.remaining) {
    const size = Math.min(options.batch, options.remaining - removal.count);
    const removed = await db.transaction(async (tx) => {
      const t = tx as unknown as CorePlatformDatabase;
      await t.execute(sql`select set_config('core_platform.audit_retention', 'on', true)`);
      const oldest = t
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(and(scope, lt(auditLog.at, cutoff)))
        .orderBy(asc(auditLog.at), asc(auditLog.id))
        .limit(size);
      return t.delete(auditLog).where(inArray(auditLog.id, oldest)).returning({ at: auditLog.at });
    });
    for (const { at } of removed) {
      if (!removal.from || at < removal.from) removal.from = at;
      if (!removal.to || at > removal.to) removal.to = at;
    }
    removal.count += removed.length;
    if (removed.length < size) break;
  }
  return removal;
}

/** One run over every org with a retention period, then the installation's records (FR-022a). */
export async function runRetention(
  db: CorePlatformDatabase,
  options: RetentionOptions,
): Promise<{ orgs: number; removed: number }> {
  const started = Date.now();
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  let removed = 0;
  let orgCount = 0;
  const failures: string[] = [];
  const cutoffFor = (days: number) => new Date(started - (options.forceCutoffDays ?? days) * DAY);

  const settings = await db
    .select({ id: orgs.id, days: orgs.auditRetentionDays })
    .from(orgs)
    .where(isNotNull(orgs.auditRetentionDays))
    .orderBy(orgs.id);
  for (const org of settings) {
    if (removed >= limit) break;
    const cutoff = cutoffFor(org.days as number);
    let removal: Removal = { count: 0, from: null, to: null };
    try {
      removal = await removeOlder(db, eq(auditLog.orgId, org.id), cutoff, {
        batch: options.batch,
        remaining: limit - removed,
      });
    } catch (error) {
      failures.push(`org ${org.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (removal.count === 0) continue;
    removed += removal.count;
    orgCount++;
    await recordAuditEvent(db, {
      action: "platform:audit:retention-applied",
      orgId: org.id,
      actor: SYSTEM_ACTOR,
      source: options.source,
      resourceType: "platform::Org",
      resourceId: org.id,
      details: {
        count: removal.count,
        from: removal.from?.toISOString() ?? null,
        to: removal.to?.toISOString() ?? null,
        days: org.days,
        cutoff: cutoff.toISOString(),
      },
    });
  }

  const [installation] = await db.select({ days: installationSettings.auditRetentionDays }).from(installationSettings);
  let own: Removal = { count: 0, from: null, to: null };
  const days = installation?.days ?? null;
  if (days !== null && removed < limit) {
    try {
      own = await removeOlder(db, isNull(auditLog.orgId), cutoffFor(days), {
        batch: options.batch,
        remaining: limit - removed,
      });
    } catch (error) {
      failures.push(`installation: ${error instanceof Error ? error.message : String(error)}`);
    }
    removed += own.count;
  }
  // Every run is recorded once for the installation, which also dates the next run (getAuditRetention).
  await recordAuditEvent(db, {
    action: "platform:audit:retention-applied",
    orgId: null,
    actor: SYSTEM_ACTOR,
    source: options.source,
    details: {
      count: own.count,
      from: own.from?.toISOString() ?? null,
      to: own.to?.toISOString() ?? null,
      days,
      orgs: orgCount,
      removed,
      ...(failures.length > 0 ? { failures: failures.length } : {}),
    },
  });
  if (failures.length > 0) {
    throw new Error(`Audit retention couldn't remove every record: ${failures.join("; ")}`);
  }
  return { orgs: orgCount, removed };
}

/**
 * The daily retention run, as the system (FR-022a). Products schedule it like checkExpiringKeys. `limit` caps the
 * records removed in one run.
 */
export async function applyAuditRetention(
  audit: CorePlatformAudit,
  options: { limit?: number | undefined } = {},
): Promise<{ orgs: number; removed: number }> {
  const internals = auditInternalsOf(audit);
  return runRetention(internals.db, {
    batch: internals.limits.retentionBatch,
    limit: options.limit,
    forceCutoffDays: internals.limits.forceCutoffDays,
    source: "system",
  });
}

/**
 * Sets an org's or the installation's retention from the operator CLI (FR-022), recorded with the old and new
 * periods. Org admins use updateOrgSettings instead.
 */
export async function setRetention(
  db: CorePlatformDatabase,
  target: { orgId: string } | { installation: true },
  days: AuditRetention["days"],
  actor: AuditActor,
): Promise<{ before: number | null; after: number | null }> {
  return db.transaction(async (tx) => {
    const t = tx as unknown as CorePlatformDatabase;
    let before: number | null;
    if ("orgId" in target) {
      const [row] = await t
        .select({ days: orgs.auditRetentionDays })
        .from(orgs)
        .where(eq(orgs.id, target.orgId))
        .for("update");
      if (!row) throw notFound();
      before = row.days;
      await t.update(orgs).set({ auditRetentionDays: days }).where(eq(orgs.id, target.orgId));
    } else {
      const [row] = await t
        .select({ days: installationSettings.auditRetentionDays })
        .from(installationSettings)
        .for("update");
      before = row?.days ?? null;
      await t
        .insert(installationSettings)
        .values({ id: true, auditRetentionDays: days })
        .onConflictDoUpdate({ target: installationSettings.id, set: { auditRetentionDays: days } });
    }
    const orgId = "orgId" in target ? target.orgId : null;
    await recordAuditEvent(t, {
      action: "platform:audit:retention-changed",
      orgId,
      actor,
      source: "cli",
      resourceType: orgId ? "platform::Org" : null,
      resourceId: orgId,
      details: { before: { auditRetentionDays: before }, after: { auditRetentionDays: days } },
    });
    return { before, after: days };
  });
}
