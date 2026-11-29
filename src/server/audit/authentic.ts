/**
 * The platform's mark on the audit records it writes (docs/security.md, section 6).
 *
 * The audit chain covers a record a minute or so after it's written, and would cover whatever is in the table by
 * then, including a record someone added with SQL. So every record the platform writes carries a mark: an HMAC under
 * the installation's `audit` key over its fields, made as it's written. The chain takes only records whose mark
 * verifies, and the console reads tamper alerts and retention runs only from those. Someone with database access
 * alone can add a record, but not one the platform takes for its own.
 *
 * The mark is made from the values before they're written, so they're first put in the form the database stores:
 * an id and a time chosen here, ids in lower case, and JSON as JSON text would carry it.
 */
import "server-only";

import { and, asc, eq, getTableColumns, isNotNull, isNull, sql } from "drizzle-orm";

import { newId } from "../../db/ids";
import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import { canonicalColumnValue, canonicalJson } from "../trust/canonical";
import { defaultTrustRuntime, type TrustRuntime } from "../trust/runtime";
import type { KeyCache } from "../trust/seal";
import { createHmac, timingSafeEqual } from "node:crypto";

type Insert = typeof auditLog.$inferInsert;
type Stored = typeof auditLog.$inferSelect;

const { mac: _mac, ...MARKED } = getTableColumns(auditLog);
/** Every column but the mark itself, in the table's order. */
export const MARKED_COLUMNS = MARKED;
const MARK = /^m1\.([1-9][0-9]{0,5})\.([A-Za-z0-9_-]{43})$/;

const lower = (value: string | null | undefined) => (typeof value === "string" ? value.toLowerCase() : null);
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** A record with every field as the database will store it. */
function complete(value: Insert): Omit<Stored, "mac"> {
  return {
    id: lower(value.id) ?? newId(),
    at: value.at instanceof Date ? new Date(value.at.getTime()) : new Date(),
    orgId: lower(value.orgId),
    appId: lower(value.appId),
    kind: value.kind,
    module: value.module ?? null,
    actorType: value.actorType,
    actorId: lower(value.actorId),
    actorLabel: value.actorLabel ?? null,
    action: value.action,
    resourceType: value.resourceType ?? null,
    resourceId: value.resourceId ?? null,
    decision: value.decision ?? null,
    determiningPolicies: json(value.determiningPolicies ?? []),
    source: value.source,
    details: json(value.details ?? {}),
  };
}

/** The mark for a record's fields: `m1.<key version>.<base64url>`. */
export function recordMark(keys: KeyCache, record: Omit<Stored, "mac">, version = keys.current.version): string {
  const key = keys.purpose("audit", version);
  if (!key) throw new Error(`The keyring has no key version ${version}`);
  const fields = Object.entries(MARKED).map(([property, column]) =>
    canonicalColumnValue(column, (record as Record<string, unknown>)[property]),
  );
  const mac = createHmac("sha256", key)
    .update(canonicalJson(["core-platform/audit-record/v1", fields]))
    .digest("base64url");
  return `m1.${version}.${mac}`;
}

/** Whether a stored record carries the platform's mark for exactly these fields. */
export function recordAuthentic(keys: KeyCache, record: Stored): boolean {
  const match = MARK.exec(record.mac ?? "");
  if (!match) return false;
  const version = Number(match[1]);
  if (!keys.purpose("audit", version)) return false;
  const expected = Buffer.from(recordMark(keys, record, version));
  const actual = Buffer.from(record.mac as string);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const TRUSTED = Symbol.for("core-platform.trusted-database");

/** The keyring of the runtime a database was wrapped with (trust/database.ts), or the process's default. */
export function auditKeysOf(db: unknown): Promise<KeyCache> {
  const runtime = (db as { [TRUSTED]?: TrustRuntime } | null)?.[TRUSTED] ?? defaultTrustRuntime();
  return runtime.keys();
}

/** One record, as it'll be stored, with its mark. */
export function markRecord(keys: KeyCache, value: Insert): Stored {
  const record = complete(value);
  return { ...record, mac: recordMark(keys, record) };
}

/**
 * Audit records ready to insert, each with its mark, made with the keys of the database they're written through.
 * Every insert into the audit log goes through this.
 */
export async function markAudit(db: unknown, values: Insert): Promise<Stored>;
export async function markAudit(db: unknown, values: Insert[]): Promise<Stored[]>;
export async function markAudit(db: unknown, values: Insert | Insert[]): Promise<Stored | Stored[]> {
  const keys = await auditKeysOf(db);
  return Array.isArray(values) ? values.map((value) => markRecord(keys, value)) : markRecord(keys, values);
}

/** The installation's record of when it began marking the audit records it writes. */
export const MARKING_STARTED = "platform:audit:marking-started";
/** Instances still on the version before, during a rolling upgrade, write unmarked records for a little longer. */
const MARKING_GRACE_MS = 15 * 60_000;
const markingSince = new WeakMap<object, number>();

/**
 * The time from which a record must carry the platform's mark to be taken for the platform's own. Records from before
 * it were written by versions that didn't mark them, and are chained as they are. It's the time of the first marked
 * record that says marking started, plus a short while for instances still being upgraded; that record is written
 * here the first time, and being chained itself, it can't be moved later.
 */
export async function markedSince(
  db: CorePlatformDatabase,
  keys: KeyCache,
  options: { start?: boolean } = {},
): Promise<number> {
  const known = markingSince.get(db);
  if (known !== undefined) return known;
  const started = async () => {
    const candidates = await db
      .select()
      .from(auditLog)
      .where(and(isNull(auditLog.orgId), eq(auditLog.action, MARKING_STARTED), isNotNull(auditLog.mac)))
      .orderBy(asc(auditLog.at), asc(sql`${auditLog.id}::text`))
      .limit(50);
    return candidates.find((record) => recordAuthentic(keys, record));
  };
  let first = await started();
  // A reader that finds none takes every unmarked record as written before marking began, and writes nothing.
  if (!first && options.start === false) return Number.POSITIVE_INFINITY;
  if (!first) {
    await db.insert(auditLog).values(
      await markAudit(db, {
        kind: "admin_change",
        orgId: null,
        actorType: "system",
        actorLabel: "core-platform",
        action: MARKING_STARTED,
        source: "core-platform",
        details: {},
      }),
    );
    // Another instance may have written one a moment earlier: the earliest counts.
    first = await started();
  }
  const since = (first?.at.getTime() ?? Date.now()) + MARKING_GRACE_MS;
  markingSince.set(db, since);
  return since;
}

/** For tests: read the start of marking from the database again. */
export function forgetMarkedSince(db: object): void {
  markingSince.delete(db);
}

/** Whether the platform wrote this record: it carries its mark, or is from before records were marked. */
export function platformWrote(keys: KeyCache, record: Stored, since: number): boolean {
  return record.mac === null ? record.at.getTime() < since : recordAuthentic(keys, record);
}
