/**
 * A state key's rows, verified: every row under the key, each checked against its seal, and all of them together
 * against the key's signed statement. A row that fails is left out. The key is **locked** when its statement doesn't
 * verify, when the rows don't add up to its digest (a row was added, removed or put back from an earlier time), or
 * when a row that can take access away fails: left out, a Deny rule would grant more than the verified data does.
 *
 * Inside a platform transaction, the rows that transaction has already changed are sealed first, so a check made
 * before committing sees the transaction's own changes as verified.
 */
import "server-only";

import { eq, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { authzVersions } from "../../db/schema/authz";
import { recordTamper } from "./alerts";
import { canonicalColumnValue } from "./canonical";
import { sealTouched } from "./database";
import { installationProtected } from "./protection";
import { loadRecordedTables } from "./recorded-tables";
import { keyCondition, presentTables, SEALED_TABLES, type SealedTable, tableName } from "./registry";
import {
  addDigest,
  checkSeal,
  checkStatement,
  digestElement,
  type KeyCache,
  statementVersion,
  ZERO_DIGEST,
} from "./seal";
import { databaseIdentity, seenFile } from "./seen";

type Row = Record<string, unknown>;
type Queryable = CorePlatformDatabase;

export type StateLock = { check: string; table: string | null; recordId?: string };

export type VerifiedState = {
  key: string;
  seq: number;
  /** Why the key is locked, or null. */
  locked: StateLock | null;
  /** The rows that verified, by table name. */
  rows: Map<string, Row[]>;
  /**
   * The rows that didn't, by table name. Nothing in them can be trusted to grant anything; a caller may still use
   * them to take access away, which is all a changed row could then do.
   */
  rejected: Map<string, Row[]>;
  failures: { table: string; recordId: string; check: string }[];
};

function recordIdOf(table: SealedTable, row: Row): string {
  return table.primaryKey
    .map((property) => String(canonicalColumnValue(table.columns[property] as never, row[property])))
    .join("/");
}

/** Whether this database connection is inside a platform transaction. */
async function inPlatformTransaction(db: Queryable): Promise<boolean> {
  const { rows } = await db.execute(sql`select current_setting('core_platform.trust', true) as trust`);
  return (rows[0] as { trust?: string } | undefined)?.trust === "on";
}

/**
 * Verified states, per database object, by key: reused while the key's statement is the same. The rows were checked
 * when they were read, so reusing them is safe even if the database has changed since without the platform.
 */
const cache = new WeakMap<object, Map<string, { statement: string | null; version: number; state: VerifiedState }>>();

/** For tests: forget every verified state, as a restart would. */
export function forgetVerifiedStates(db: object): void {
  cache.delete(db);
}

/** Loads and verifies every row under a state key. */
export async function loadVerifiedState(
  db: Queryable,
  keys: KeyCache,
  key: string,
  options: { report?: boolean; tables?: SealedTable[]; attempt?: number } = {},
): Promise<VerifiedState> {
  const inTransaction = await inPlatformTransaction(db);
  if (inTransaction) await sealTouched(db as never, keys);
  const [state] = await db
    .select({
      seq: authzVersions.seq,
      digest: authzVersions.digest,
      statement: authzVersions.statement,
      version: authzVersions.version,
    })
    .from(authzVersions)
    .where(eq(authzVersions.key, key));
  const seq = state?.seq ?? 0;
  const reusable = !inTransaction && !options.tables;
  const cached = reusable ? cache.get(db)?.get(key) : undefined;
  // The database's own triggers bump `version` on any change to the records that decide access, the platform's or
  // not, so a change made with SQL is read and checked again.
  const version = state?.version ?? 0;
  if (
    cached &&
    cached.statement === (state?.statement ?? null) &&
    cached.state.seq === seq &&
    cached.version === version
  ) {
    return cached.state;
  }
  // The statement and the rows are read one query at a time, so a change committed in between reads as a mismatch.
  // When the statement moved meanwhile, read again: what's still wrong after a few tries is real.
  let current = state;
  let read = await readState(db, keys, key, current, options);
  for (let attempt = 0; attempt < 3 && (read.locked || read.failures.length > 0); attempt++) {
    const [again] = await db
      .select({
        seq: authzVersions.seq,
        digest: authzVersions.digest,
        statement: authzVersions.statement,
        version: authzVersions.version,
      })
      .from(authzVersions)
      .where(eq(authzVersions.key, key));
    if ((again?.seq ?? 0) === (current?.seq ?? 0) && (again?.statement ?? null) === (current?.statement ?? null)) break;
    current = again;
    read = await readState(db, keys, key, current, options);
  }
  const { rows, rejected, failures } = read;
  let { locked } = read;
  const readSeq = current?.seq ?? 0;
  // A counter lower than this instance has seen means the database was put back from an older copy.
  const identity = await databaseIdentity(db);
  const seen = seenFile().get(keys, identity, key);
  if (!locked && readSeq < seen) {
    // Another transaction may have committed, and recorded what it saw, after this read began: read again then.
    const [latest] = await db.select({ seq: authzVersions.seq }).from(authzVersions).where(eq(authzVersions.key, key));
    if ((latest?.seq ?? 0) >= seen && (options.attempt ?? 0) < 3) {
      return loadVerifiedState(db, keys, key, { ...options, attempt: (options.attempt ?? 0) + 1 });
    }
    locked = { check: "behind", table: null };
  }
  if (locked && !(await installationProtected(db as never))) locked = null;
  if (!locked && !inTransaction) seenFile().record(keys, identity, key, readSeq);

  if (options.report !== false) {
    for (const failure of failures) {
      recordTamper(db, { check: failure.check, table: failure.table, stateKey: key, recordId: failure.recordId });
    }
    if (locked && !locked.recordId) recordTamper(db, { check: locked.check, table: null, stateKey: key });
  }
  const result = { key, seq: readSeq, locked, rows, rejected, failures };
  if (reusable && !locked) {
    let entries = cache.get(db);
    if (!entries) {
      entries = new Map();
      cache.set(db, entries);
    }
    entries.set(key, { statement: current?.statement ?? null, version: current?.version ?? 0, state: result });
    if (entries.size > 500) entries.delete(entries.keys().next().value as string);
  }
  return result;
}

async function readState(
  db: Queryable,
  keys: KeyCache,
  key: string,
  state: { seq: number; digest: string | null; statement: string | null } | undefined,
  options: { tables?: SealedTable[] },
) {
  const seq = state?.seq ?? 0;
  const keyVersion = statementVersion(state?.statement) ?? keys.current.version;
  const rows = new Map<string, Row[]>();
  const rejected = new Map<string, Row[]>();
  const failures: VerifiedState["failures"] = [];
  let digest = ZERO_DIGEST;
  let restrictingFailure: StateLock | null = null;
  // Tables under seal that this process's code doesn't declare count too (recorded-tables.ts).
  if (!options.tables) await loadRecordedTables(db, keys);
  const present = await presentTables(db as never);
  for (const table of options.tables ?? SEALED_TABLES) {
    const condition = keyCondition(table, key);
    if (!condition || !present.has(tableName(table))) continue;
    const found = (await db
      .select()
      .from(table.table as never)
      .where(condition)) as Row[];
    const kept: Row[] = [];
    for (const row of found) {
      const primaryKey = table.primaryKey.map((property) =>
        canonicalColumnValue(table.columns[property] as never, row[property]),
      );
      // Every row counts toward the digest with the seal it has, so one added or removed changes the sum.
      digest = addDigest(digest, digestElement(keys, keyVersion, table.name, primaryKey, String(row.seal ?? "")));
      const check = checkSeal(keys, table, row);
      if (check === "ok") {
        kept.push(row);
        continue;
      }
      const recordId = recordIdOf(table, row);
      failures.push({ table: table.name, recordId, check: `seal-${check}` });
      rejected.set(table.name, [...(rejected.get(table.name) ?? []), row]);
      if (table.restricts && !restrictingFailure)
        restrictingFailure = { check: `seal-${check}`, table: table.name, recordId };
    }
    rows.set(table.name, kept);
  }

  let locked: StateLock | null = null;
  // Only the tables a caller asked for were read, so the digest can only be compared when it read them all.
  if (!options.tables) {
    if (!state?.statement) {
      // A key the platform never signed has no rows, unless someone added them.
      if (digest !== ZERO_DIGEST) locked = { check: "statement-missing", table: null };
    } else {
      const statement = checkStatement(keys, state.statement, key, seq, state.digest);
      if (statement !== "ok") locked = { check: `statement-${statement}`, table: null };
      else if (state.digest !== digest) locked = { check: "digest", table: null };
    }
  }
  locked ??= restrictingFailure;
  return { rows, rejected, failures, locked };
}

/** The rows of one table in a verified state. */
export function rowsOf<T = Row>(state: VerifiedState, table: string): T[] {
  return (state.rows.get(table) ?? []) as T[];
}

/** The rows of one table that didn't verify. Use them only to take access away. */
export function rejectedOf<T = Row>(state: VerifiedState, table: string): T[] {
  return (state.rejected.get(table) ?? []) as T[];
}
