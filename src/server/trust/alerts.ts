/**
 * Tamper alerts: an audit record, `platform:trust:tamper-detected`, and one JSON line on the server log for the
 * operator's monitoring, each time a check fails. The same failure is reported at most once an hour per process, so a
 * broken row read on every request doesn't flood either. An alert names what failed and where, never a value, hash or
 * key.
 */
import "server-only";

import { and, desc, eq, type SQL, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import { auditKeysOf, markAudit, markedSince, platformWrote } from "../audit/authentic";
import { describeError } from "../shared/log-error";

export type TamperFailure = {
  /** Which check failed, such as `seal-mismatch`, `digest` or `statement-missing`. */
  check: string;
  /** The table of the record that failed, or null for a whole state key. */
  table: string | null;
  stateKey: string | null;
  /** The record's primary key, when one record failed. */
  recordId?: string;
};

export const TAMPER_DETECTED = "platform:trust:tamper-detected";
export const TAMPER_RESOLVED = "platform:trust:tamper-resolved";

const REPEAT_MS = 60 * 60 * 1000;
const recent = new Map<string, number>();

type Inserter = {
  insert: (table: typeof auditLog) => { values: (row: Record<string, unknown>) => PromiseLike<unknown> };
};

function orgOf(stateKey: string | null): string | null {
  return stateKey?.startsWith("org:") ? stateKey.slice(4) : null;
}

/** Records a failed check, unless the same one was recorded in the last hour. Never throws. */
export function recordTamper(db: unknown, failure: TamperFailure, now = Date.now()): void {
  const fingerprint = [failure.check, failure.table, failure.stateKey, failure.recordId ?? ""].join("|");
  const last = recent.get(fingerprint);
  if (last !== undefined && now - last < REPEAT_MS) return;
  recent.set(fingerprint, now);
  if (recent.size > 10_000) recent.clear();
  console.error(
    JSON.stringify({
      event: "core-platform.tamper",
      check: failure.check,
      table: failure.table,
      stateKey: failure.stateKey,
      recordId: failure.recordId ?? null,
    }),
  );
  const details: Record<string, unknown> = {
    check: failure.check,
    recordKind: failure.table,
    stateKey: failure.stateKey,
    ...(failure.recordId ? { recordId: failure.recordId } : {}),
  };
  void markAudit(db, {
    kind: "admin_change",
    orgId: orgOf(failure.stateKey),
    actorType: "system",
    actorLabel: "core-platform",
    action: TAMPER_DETECTED,
    resourceType: failure.table,
    resourceId: failure.recordId ?? null,
    source: "core-platform",
    details,
  })
    .then((record) => (db as Inserter).insert(auditLog).values(record))
    .catch((error: unknown) => {
      console.error("[core-platform] couldn't record a tamper alert", describeError(error));
    });
}

/** For tests: forget which alerts were recorded recently. */
export function forgetRecentTamper(): void {
  recent.clear();
}

export type TamperSummary = { count: number; latestAt: string };

const summaries = new Map<string, { at: number; summary: TamperSummary | null }>();

type Querier = { execute: (query: SQL) => Promise<{ rows: unknown[] }> };

/**
 * The org's tamper alerts since the last time they were resolved, or null when there are none. The shell asks on
 * every page: two lookups in the audit log's org-and-action index, kept for a few seconds.
 */
export async function tamperSummary(db: Querier, orgId: string, now = Date.now()): Promise<TamperSummary | null> {
  const cached = summaries.get(orgId);
  if (cached && now - cached.at < 5_000) return cached.summary;
  const resolved = await lastResolved(db, orgId);
  const { rows } = await db.execute(sql`
    select count(*)::int as count, max(at) as latest
      from core_platform.audit_log
     where org_id = ${orgId} and action = ${TAMPER_DETECTED}
       and at > ${resolved ? resolved.toISOString() : "-infinity"}::timestamptz`);
  const row = rows[0] as { count: number; latest: Date | string | null } | undefined;
  const summary =
    row && row.count > 0 && row.latest ? { count: row.count, latestAt: new Date(row.latest).toISOString() } : null;
  summaries.set(orgId, { at: now, summary });
  if (summaries.size > 1000) summaries.clear();
  return summary;
}

/**
 * When the org's alerts were last resolved, by a record the platform wrote. A `tamper-resolved` record added with
 * SQL carries no mark the platform made, so it doesn't clear the notice.
 */
async function lastResolved(db: Querier, orgId: string): Promise<Date | null> {
  const selector = db as unknown as CorePlatformDatabase;
  if (typeof selector.select !== "function") return null;
  const records = await selector
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, TAMPER_RESOLVED)))
    .orderBy(desc(auditLog.at))
    .limit(20);
  if (records.length === 0) return null;
  const keys = await auditKeysOf(db);
  const since = await markedSince(selector, keys, { start: false });
  return records.find((record) => platformWrote(keys, record, since))?.at ?? null;
}

/** Forgets an org's cached summary, after its alerts are resolved. */
export function forgetTamperSummary(orgId: string): void {
  summaries.delete(orgId);
}
