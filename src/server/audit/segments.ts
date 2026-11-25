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

import { and, asc, desc, eq, getTableColumns, inArray, isNull, lt, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import { auditSegments } from "../../db/schema/trust";
import { canonicalColumnValue, canonicalJson } from "../trust/canonical";
import type { KeyCache } from "../trust/seal";
import { databaseIdentity, seenFile } from "../trust/seen";
import { createHmac, timingSafeEqual } from "node:crypto";

type Record_ = typeof auditLog.$inferSelect;
type Entry = [string, number, string];

const COLUMNS = getTableColumns(auditLog);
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
  await db.transaction(async (tx) => {
    const { rows } = await tx.execute(sql`select pg_try_advisory_xact_lock(${LOCK}) as locked`);
    if (!(rows[0] as { locked?: boolean } | undefined)?.locked) return;
    // Only scopes with records since this process's last run; the first run looks at everything once.
    const since = sealedUpTo.get(db) ?? new Date(0);
    const scopes = await tx.execute(sql`
      select distinct org_id from core_platform.audit_log where at >= ${since} and at < ${before}`);
    for (const { org_id } of scopes.rows as { org_id: string | null }[]) {
      covered += await sealScope(tx as never, keys, org_id, before, options.preProtection ?? false, identity);
    }
    // The next run looks again a little before this one's edge, for records that committed late.
    sealedUpTo.set(db, new Date(before.getTime() - (options.marginMs ?? MARGIN_MS)));
  });
  return covered;
}

const sealedUpTo = new WeakMap<object, Date>();

/** For tests: look at every record again on the next run, as a fresh process would. */
export function forgetSealerProgress(db: object): void {
  sealedUpTo.delete(db);
}

async function sealScope(
  db: CorePlatformDatabase,
  keys: KeyCache,
  orgId: string | null,
  before: Date,
  preProtection: boolean,
  identity: string,
): Promise<number> {
  const scope = scopeOf(orgId);
  let covered = 0;
  for (;;) {
    const [last] = await db
      .select()
      .from(auditSegments)
      .where(eq(auditSegments.scope, scope))
      .orderBy(desc(auditSegments.number))
      .limit(1);
    // Compared in the database, where times keep their microseconds.
    const after = last
      ? sql`(${auditLog.at}, ${auditLog.id}::text) > (select s.last_at, s.last_id from core_platform.audit_segments s where s.scope = ${scope} and s.number = ${last.number})`
      : undefined;
    const records = await db
      .select()
      .from(auditLog)
      .where(and(orgId ? eq(auditLog.orgId, orgId) : isNull(auditLog.orgId), lt(auditLog.at, before), after))
      .orderBy(asc(auditLog.at), asc(sql`${auditLog.id}::text`))
      .limit(BATCH);
    if (records.length === 0) break;
    const { version } = auditKey(keys);
    const entries: Entry[] = records.map((record) => [
      record.id,
      record.at.getTime(),
      recordChecksum(keys, record, version),
    ]);
    const number = (last?.number ?? 0) + 1;
    const chain = chainValue(keys, version, last?.chain ?? "", scope, number, entries);
    const tail = records.at(-1) as Record_;
    await db.insert(auditSegments).values({
      scope,
      number,
      firstAt: (records[0] as Record_).at,
      lastAt: sql`(select at from core_platform.audit_log where id = ${tail.id})`,
      lastId: tail.id,
      records: entries,
      chain,
      preProtection,
    });
    seenFile().record(keys, identity, seenKey(scope), number);
    covered += records.length;
    if (records.length < BATCH) break;
  }
  return covered;
}

export type AuditProblem = { scope: string; segment: number | null; recordId?: string; problem: string };

/** The latest time retention reached for a scope, from its own records of each run. */
async function retentionReached(db: CorePlatformDatabase, orgId: string | null): Promise<number> {
  const { rows } = await db.execute(sql`
    select max((details->>'to')::timestamptz) as reached from core_platform.audit_log
     where action = 'platform:audit:retention-applied' and org_id is not distinct from ${orgId}`);
  const reached = (rows[0] as { reached?: string | Date | null } | undefined)?.reached;
  return reached ? new Date(reached).getTime() : Number.NEGATIVE_INFINITY;
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Checks every scope's chain, every segment's records and their checksums, and the latest segment against what this
 * instance has seen. Returns each problem, or none.
 */
export async function verifyAuditLog(
  db: CorePlatformDatabase,
  keys: KeyCache,
): Promise<{ segments: number; problems: AuditProblem[] }> {
  const problems: AuditProblem[] = [];
  let segments = 0;
  const identity = await databaseIdentity(db);
  const scopes = (await db.selectDistinct({ scope: auditSegments.scope }).from(auditSegments)).map((row) => row.scope);
  for (const scope of scopes) {
    const orgId = scope === "install" ? null : scope.slice(4);
    const reached = await retentionReached(db, orgId);
    const rows = await db
      .select()
      .from(auditSegments)
      .where(eq(auditSegments.scope, scope))
      .orderBy(asc(auditSegments.number));
    let previous = "";
    let expected = 1;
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
          if (at > reached)
            problems.push({ scope, segment: segment.number, recordId: id, problem: "the record was removed" });
          continue;
        }
        if (!same(recordChecksum(keys, record, versionOf(checksum)), checksum)) {
          problems.push({ scope, segment: segment.number, recordId: id, problem: "the record was changed" });
        }
      }
    }
    // A record from before the latest segment's end that no segment holds was written outside the platform, or put
    // back after its segment closed.
    const last = rows.at(-1);
    if (last) {
      const chained = new Set(rows.flatMap((segment) => segment.records.map(([id]) => id)));
      const earlier = await db
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            orgId ? eq(auditLog.orgId, orgId) : isNull(auditLog.orgId),
            sql`(${auditLog.at}, ${auditLog.id}::text) <= (select s.last_at, s.last_id from core_platform.audit_segments s where s.scope = ${scope} and s.number = ${last.number})`,
          ),
        );
      for (const { id } of earlier) {
        if (!chained.has(id))
          problems.push({ scope, segment: null, recordId: id, problem: "the record isn't in the chain" });
      }
    }
    const seen = seenFile().get(keys, identity, seenKey(scope));
    const latest = rows.at(-1)?.number ?? 0;
    if (latest < seen)
      problems.push({ scope, segment: null, problem: `segments after ${latest} are gone; this instance saw ${seen}` });
  }
  return { segments, problems };
}
