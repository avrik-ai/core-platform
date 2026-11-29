/**
 * The audit log's chain (docs/security.md). Every few seconds, one console instance closes a segment per org (and one
 * for the installation's own records) over the records written since the last, once they're a minute old:
 *
 * - each record gets a checksum, an HMAC under the `audit` key over its every field;
 * - the segment holds each record's id, time and checksum, and a chain value: an HMAC over the previous segment's
 *   chain value and this segment's records.
 *
 * So a record edited or forged after its segment closed doesn't match its checksum, one removed is missing from its
 * segment, and a segment removed or changed breaks the chain. Each instance also remembers the latest segment it has
 * seen per scope (seen.json, outside the database), so removing the newest segments shows too. Records retention
 * removes are told apart: they're missing only up to the time the org's last retention run reached.
 *
 * Records written in the minute before a segment closes aren't covered yet; removing one then goes unseen.
 */
import "server-only";

import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import { auditSegments } from "../../db/schema/trust";
import { recordTamper } from "../trust/alerts";
import { canonicalColumnValue, canonicalJson } from "../trust/canonical";
import type { KeyCache } from "../trust/seal";
import { databaseIdentity, seenFile } from "../trust/seen";
import { MARKED_COLUMNS, markedSince, platformWrote } from "./authentic";

export { forgetMarkedSince, MARKING_STARTED, markedSince, platformWrote } from "./authentic";

import { createHmac, timingSafeEqual } from "node:crypto";

type Record_ = typeof auditLog.$inferSelect;
type Entry = [string, number, string];

/** The fields a checksum covers: every one but the record's own mark, which is made from the same fields. */
const COLUMNS = MARKED_COLUMNS;
const MARGIN_MS = 60_000;
const BATCH = 5_000;
const LOCK = sql`hashtext('core_platform:audit_segments')`;

const scopeOf = (orgId: string | null) => (orgId ? `org:${orgId}` : "install");
const seenKey = (scope: string) => `audit:${scope}`;

function auditKey(keys: KeyCache): { version: number; key: Buffer } {
  const version = keys.current.version;
  return { version, key: keys.purpose("audit", version) as Buffer };
}

/** A record's checksum: `a1.<key version>.<base64url>`. */
export function recordChecksum(keys: KeyCache, record: Record_, version = keys.current.version): string {
  const key = keys.purpose("audit", version);
  if (!key) throw new Error(`The keyring has no key version ${version}`);
  const fields = Object.entries(COLUMNS).map(([property, column]) =>
    canonicalColumnValue(column, (record as Record<string, unknown>)[property]),
  );
  const mac = createHmac("sha256", key)
    .update(canonicalJson(["core-platform/audit/v1", fields]))
    .digest("base64url");
  return `a1.${version}.${mac}`;
}

function chainValue(
  keys: KeyCache,
  version: number,
  previous: string,
  scope: string,
  number: number,
  records: Entry[],
) {
  const key = keys.purpose("audit", version);
  if (!key) throw new Error(`The keyring has no key version ${version}`);
  const mac = createHmac("sha256", key)
    .update(canonicalJson(["core-platform/audit-chain/v1", previous, scope, number, records]))
    .digest("base64url");
  return `c1.${version}.${mac}`;
}

const versionOf = (value: string) => Number(value.split(".")[1]);

/**
 * Closes segments over the records old enough, for every scope that has any. One instance at a time does it; the
 * others skip. Returns how many records it covered.
 */
export async function sealAuditLog(
  db: CorePlatformDatabase,
  keys: KeyCache,
  options: { now?: Date; preProtection?: boolean; marginMs?: number } = {},
): Promise<number> {
  const before = new Date((options.now ?? new Date()).getTime() - (options.marginMs ?? MARGIN_MS));
  let covered = 0;
  const identity = await databaseIdentity(db);
  const marked = await markedSince(db, keys);
  await db.transaction(async (tx) => {
    const { rows } = await tx.execute(sql`select pg_try_advisory_xact_lock(${LOCK}) as locked`);
    if (!(rows[0] as { locked?: boolean } | undefined)?.locked) return;
    // Only scopes with records since this process's last run; the first run looks at everything once. Every five
    // minutes, the last day's too, for records that arrived late.
    const now = (options.now ?? new Date()).getTime();
    const scanLate = now - (lateScannedAt.get(db) ?? 0) >= LATE_SCAN_MS;
    const recorded = sealedUpTo.get(db) ?? new Date(0);
    const since =
      scanLate && recorded.getTime() > before.getTime() - LATE_MS ? new Date(before.getTime() - LATE_MS) : recorded;
    const scopes = await tx.execute(sql`
      select distinct org_id from core_platform.audit_log where at >= ${since} and at < ${before}`);
    for (const { org_id } of scopes.rows as { org_id: string | null }[]) {
      covered += await sealScope(tx as never, keys, org_id, before, {
        preProtection: options.preProtection ?? false,
        identity,
        scanLate,
        since: marked,
        report: db,
      });
    }
    if (scanLate) lateScannedAt.set(db, now);
    // The next run looks again a little before this one's edge, for records that committed late.
    sealedUpTo.set(db, new Date(before.getTime() - (options.marginMs ?? MARGIN_MS)));
  });
  return covered;
}

const sealedUpTo = new WeakMap<object, Date>();
const lateScannedAt = new WeakMap<object, number>();
const LATE_SCAN_MS = 5 * 60_000;

/** For tests: look at every record again on the next run, as a fresh process would. */
export function forgetSealerProgress(db: object): void {
  sealedUpTo.delete(db);
  lateScannedAt.delete(db);
}

/** How far back a record may arrive late: backends report records up to a day old. */
const LATE_MS = 25 * 3_600_000;

async function sealScope(
  db: CorePlatformDatabase,
  keys: KeyCache,
  orgId: string | null,
  before: Date,
  options: { preProtection: boolean; identity: string; scanLate: boolean; since: number; report: unknown },
): Promise<number> {
  const { preProtection, identity, scanLate, since } = options;
  const scope = scopeOf(orgId);
  const inScope = orgId ? eq(auditLog.orgId, orgId) : isNull(auditLog.orgId);
  let covered = 0;
  for (;;) {
    const [last] = await db
      .select()
      .from(auditSegments)
      .where(eq(auditSegments.scope, scope))
      .orderBy(desc(auditSegments.number))
      .limit(1);
    // A chain this instance has seen is never started again from the beginning: its segments were removed.
    if (!last && seenFile().get(keys, identity, seenKey(scope)) > 0) return covered;
    // Compared in the database, where times keep their microseconds.
    const cursor = last
      ? sql`(select s.last_at, s.last_id from core_platform.audit_segments s where s.scope = ${scope} and s.number = ${last.number})`
      : undefined;
    const records = await db
      .select()
      .from(auditLog)
      .where(
        and(
          inScope,
          lt(auditLog.at, before),
          cursor ? sql`(${auditLog.at}, ${auditLog.id}::text) > ${cursor}` : undefined,
        ),
      )
      .orderBy(asc(auditLog.at), asc(sql`${auditLog.id}::text`))
      .limit(BATCH);
    // Records that arrived after their time's segment closed, such as a backend's after an outage: they go in the
    // next segment, after the others.
    const late =
      last && scanLate ? await lateRecords(db, scope, inScope, before, cursor as never, BATCH - records.length) : [];
    if (records.length === 0 && late.length === 0) break;
    const { version } = auditKey(keys);
    // Only what the platform wrote goes in the chain. A record added with SQL has no mark the platform made: it's
    // left out, which `audit verify` then shows, and an alert is raised.
    const fetched = [...records, ...late];
    const all = fetched.filter((record) => platformWrote(keys, record, since));
    for (const record of fetched) {
      if (all.includes(record)) continue;
      recordTamper(options.report, {
        check: "audit-unmarked",
        table: "audit_log",
        stateKey: scope,
        recordId: record.id,
      });
    }
    if (all.length === 0 && records.length === 0) break;
    const entries: Entry[] = all.map((record) => [
      record.id,
      record.at.getTime(),
      recordChecksum(keys, record, version),
    ]);
    const number = (last?.number ?? 0) + 1;
    const chain = chainValue(keys, version, last?.chain ?? "", scope, number, entries);
    const tail = records.at(-1);
    await db.insert(auditSegments).values({
      scope,
      number,
      firstAt: ((all[0] ?? records[0]) as Record_).at,
      // The cursor moves past the records in time order only; late ones leave it where it was.
      lastAt: tail
        ? sql`(select at from core_platform.audit_log where id = ${tail.id})`
        : sql`(select last_at from core_platform.audit_segments where scope = ${scope} and number = ${last?.number})`,
      lastId: tail?.id ?? (last?.lastId as string),
      records: entries,
      chain,
      preProtection,
    });
    seenFile().record(keys, identity, seenKey(scope), number);
    covered += all.length;
    if (fetched.length < BATCH) break;
  }
  return covered;
}

/** Records of a scope from the last day, before the cursor, that no segment holds. */
async function lateRecords(
  db: CorePlatformDatabase,
  scope: string,
  inScope: ReturnType<typeof eq>,
  before: Date,
  cursor: ReturnType<typeof sql>,
  limit: number,
): Promise<Record_[]> {
  if (limit <= 0) return [];
  const since = new Date(before.getTime() - LATE_MS);
  const candidates = await db
    .select()
    .from(auditLog)
    .where(
      and(
        inScope,
        gte(auditLog.at, since),
        lt(auditLog.at, before),
        sql`(${auditLog.at}, ${auditLog.id}::text) <= ${cursor}`,
      ),
    )
    .orderBy(asc(auditLog.at), asc(sql`${auditLog.id}::text`));
  if (candidates.length === 0) return [];
  // Segments that closed in the last day, plus a margin, are the only ones that can hold records from it.
  const recent = await db
    .select({ records: auditSegments.records })
    .from(auditSegments)
    .where(and(eq(auditSegments.scope, scope), gte(auditSegments.closedAt, new Date(since.getTime() - LATE_MS))));
  const held = new Set(recent.flatMap((segment) => segment.records.map(([id]) => id)));
  return candidates.filter((record) => !held.has(record.id)).slice(0, limit);
}

export type AuditProblem = { scope: string; segment: number | null; recordId?: string; problem: string };

/** Retention keeps records at least this long, so a retention record can never claim to have reached later. */
const MIN_RETENTION_MS = 365 * 86_400_000;

/**
 * How far a chained, verified retention record says retention reached, never later than its own time less the
 * shortest retention: a retention record added with SQL isn't chained, so it can't excuse a removal.
 */
function retentionPoint(record: Record_): number {
  const to = Date.parse(String((record.details as { to?: unknown } | null)?.to ?? ""));
  if (!Number.isFinite(to)) return Number.NEGATIVE_INFINITY;
  return Math.min(to, record.at.getTime() - MIN_RETENTION_MS);
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Checks every scope's chain, every segment's records and their checksums, and the latest segment against what this
 * instance has seen. Returns each problem, or none. With `closedSince`, only the segments closed since then are
 * checked, each against the one before it, and the records since then that no segment holds: the console's own
 * regular check, which doesn't read the whole log.
 */
export async function verifyAuditLog(
  db: CorePlatformDatabase,
  keys: KeyCache,
  options: { closedSince?: Date } = {},
): Promise<{ segments: number; problems: AuditProblem[] }> {
  const { closedSince } = options;
  const problems: AuditProblem[] = [];
  let segments = 0;
  const identity = await databaseIdentity(db);
  const since = await markedSince(db, keys, { start: false });
  // Every scope with segments, and every scope this instance has seen segments of: removing all of a scope's
  // segments doesn't take it out of the check.
  const scopes = new Set(
    (await db.selectDistinct({ scope: auditSegments.scope }).from(auditSegments)).map((row) => row.scope),
  );
  for (const key of seenFile().keysOf(keys, identity)) if (key.startsWith("audit:")) scopes.add(key.slice(6));
  for (const scope of [...scopes].sort()) {
    const orgId = scope === "install" ? null : scope.slice(4);
    let reached = Number.NEGATIVE_INFINITY;
    const missing: { segment: number; id: string; at: number }[] = [];
    const rows = await db
      .select()
      .from(auditSegments)
      .where(and(eq(auditSegments.scope, scope), closedSince ? gte(auditSegments.closedAt, closedSince) : undefined))
      .orderBy(asc(auditSegments.number));
    let previous = "";
    let expected = 1;
    // A check of recent segments starts from the one before them, taken as it is.
    const firstNumber = rows[0]?.number ?? 0;
    if (closedSince && firstNumber > 1) {
      const [before] = await db
        .select({ chain: auditSegments.chain })
        .from(auditSegments)
        .where(and(eq(auditSegments.scope, scope), eq(auditSegments.number, firstNumber - 1)));
      if (before) {
        previous = before.chain;
        expected = firstNumber;
      }
    }
    for (const segment of rows) {
      segments++;
      if (segment.number !== expected) {
        problems.push({ scope, segment: segment.number, problem: `segment ${expected} is missing` });
      }
      expected = segment.number + 1;
      const version = versionOf(segment.chain);
      if (!keys.purpose("audit", version)) {
        problems.push({
          scope,
          segment: segment.number,
          problem: `made with key version ${version}, which isn't configured`,
        });
        previous = segment.chain;
        continue;
      }
      if (!same(chainValue(keys, version, previous, scope, segment.number, segment.records), segment.chain)) {
        problems.push({
          scope,
          segment: segment.number,
          problem: "the chain doesn't match: the segment was changed or one before it",
        });
      }
      previous = segment.chain;
      const ids = segment.records.map(([id]) => id);
      const present = new Map(
        (ids.length ? await db.select().from(auditLog).where(inArray(auditLog.id, ids)) : []).map((record) => [
          record.id,
          record,
        ]),
      );
      for (const [id, at, checksum] of segment.records) {
        const record = present.get(id);
        if (!record) {
          missing.push({ segment: segment.number, id, at });
          continue;
        }
        if (!same(recordChecksum(keys, record, versionOf(checksum)), checksum)) {
          problems.push({ scope, segment: segment.number, recordId: id, problem: "the record was changed" });
        } else if (record.action === "platform:audit:retention-applied" && platformWrote(keys, record, since)) {
          // Only a retention run the platform recorded excuses a removal.
          reached = Math.max(reached, retentionPoint(record));
        }
      }
    }
    for (const gone of missing) {
      if (gone.at > reached)
        problems.push({ scope, segment: gone.segment, recordId: gone.id, problem: "the record was removed" });
    }
    // A record from before the latest segment's end that no segment holds was written outside the platform, or put
    // back after its segment closed.
    const last = rows.at(-1);
    if (last) {
      const chained = new Set(rows.flatMap((segment) => segment.records.map(([id]) => id)));
      const earlier = await db
        .select()
        .from(auditLog)
        .where(
          and(
            orgId ? eq(auditLog.orgId, orgId) : isNull(auditLog.orgId),
            closedSince ? gte(auditLog.at, closedSince) : undefined,
            sql`(${auditLog.at}, ${auditLog.id}::text) <= (select s.last_at, s.last_id from core_platform.audit_segments s where s.scope = ${scope} and s.number = ${last.number})`,
          ),
        );
      for (const record of earlier) {
        if (chained.has(record.id)) continue;
        const written = platformWrote(keys, record, since);
        // The regular check runs while records still arrive: one the platform wrote that reached the database late,
        // such as a backend's after an outage, joins the chain at the sealer's next look back.
        if (closedSince && written) continue;
        problems.push({
          scope,
          segment: null,
          recordId: record.id,
          problem: written ? "the record isn't in the chain" : "the record wasn't written by core-platform",
        });
      }
    }
    const seen = seenFile().get(keys, identity, seenKey(scope));
    const latest = rows.at(-1)?.number ?? 0;
    if (latest < seen)
      problems.push({ scope, segment: null, problem: `segments after ${latest} are gone; this instance saw ${seen}` });
  }
  return { segments, problems };
}
