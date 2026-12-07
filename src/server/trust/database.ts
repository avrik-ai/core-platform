/**
 * The platform's database, sealing what it writes. `trustedDatabase()` wraps a Drizzle database so that:
 *
 * - every `transaction()` is a platform transaction: it turns on the session setting the triggers look for
 *   (triggers.ts), and before committing it seals every sealed row the transaction touched and updates each affected
 *   state key's statement;
 * - an `insert`, `update` or `delete` on a sealed table outside a transaction runs in one;
 * - an update that sets only columns a seal leaves out runs as it is, since it changes nothing a seal covers.
 *
 * Before resealing a row it changed, a transaction checks the row's old values against their seal, so a change made
 * with SQL can't be approved by a later change the platform makes to the same row. It also checks that the trigger
 * function is the platform's own.
 */
import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

import type { CorePlatformDatabase } from "../../db/migrate";
import { authzVersions } from "../../db/schema/authz";
import { canonicalColumnValue } from "./canonical";
import { installationProtected } from "./protection";
import { loadRecordedTables } from "./recorded-tables";
import {
  declaredExtensionTables,
  joinedLater,
  keyCondition,
  presentTables,
  primaryKeyOf,
  rowFromColumns,
  SEALED_TABLES,
  type SealedTable,
  sealedTableFor,
  sealedTableNamed,
  stateKeyOf,
  tableName,
} from "./registry";
import { defaultTrustRuntime, type TrustRuntime } from "./runtime";
import { schemaProblem, tableFingerprint } from "./schema-guard";
import {
  addDigest,
  checkSeal,
  checkStatement,
  digestElement,
  type KeyCache,
  type SealCheck,
  sealRow,
  signStatement,
  statementVersion,
  subtractDigest,
  ZERO_DIGEST,
} from "./seal";
import { databaseIdentity, seenFile } from "./seen";
import { TOUCH_FUNCTION_VERSIONS, TOUCHED_TABLE_SQL } from "./triggers";
import { AsyncLocalStorage } from "node:async_hooks";

type Row = Record<string, unknown>;
type Transaction = Parameters<Parameters<CorePlatformDatabase["transaction"]>[0]>[0];
type Queryable = CorePlatformDatabase | Transaction;

/** A check failed while the platform was writing, so the write was refused and nothing was committed. */
export class TamperError extends Error {
  override name = "TamperError";
  constructor(
    readonly check: string,
    readonly stateKey: string | null,
    readonly table: string | null,
    message: string,
  ) {
    super(message);
  }
}

const TRUSTED = Symbol.for("core-platform.trusted-database");

const PLAIN = Symbol.for("core-platform.plain-database");

/**
 * The database a trusted database wraps, whose transactions don't seal. Only the operator's repair uses it: it
 * changes records that don't verify, which a platform transaction refuses to touch.
 */
export function plainDatabase<T extends CorePlatformDatabase>(db: T): T {
  return ((db as { [PLAIN]?: T })[PLAIN] ?? db) as T;
}

/** The runtime a trusted database uses, or undefined for a plain Drizzle database. */
export function trustRuntimeOf(db: unknown): TrustRuntime | undefined {
  return (db as { [TRUSTED]?: TrustRuntime } | null)?.[TRUSTED];
}

/** Wraps a database so everything the platform writes to it is sealed. Wrapping twice returns the same database. */
export function trustedDatabase<T extends CorePlatformDatabase>(
  db: T,
  runtime: TrustRuntime = defaultTrustRuntime(),
): T {
  if (trustRuntimeOf(db)) return db;
  return new Proxy(db, {
    get(target, property) {
      if (property === TRUSTED) return runtime;
      if (property === PLAIN) return target;
      if (property === "transaction") {
        return (fn: (tx: Transaction) => Promise<unknown>, config?: Parameters<T["transaction"]>[1]) =>
          platformTransaction(target, runtime, fn, config);
      }
      if (property === "insert" || property === "update" || property === "delete") {
        return (table: unknown) => {
          const sealed = sealedTableFor(table);
          const method = (target[property] as (table: unknown) => unknown).bind(target);
          return sealed ? deferredWrite(target, runtime, property, sealed, table) : method(table);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as T;
}

const active = new AsyncLocalStorage<Transaction>();

/**
 * The platform transaction this code runs in, if any: hooks that run inside one, such as a session made in the same
 * transaction as its person's records, read through it to see what it has written so far.
 */
export function currentPlatformTransaction(): Transaction | undefined {
  return active.getStore();
}

/** The records of `table` this platform transaction has written so far, by their primary key as JSON. */
export async function touchedHere(tx: Transaction, table: string): Promise<Set<string>> {
  const rows = (await tx.execute(sql`select pk::text as pk from pg_temp.trust_touched where tbl = ${table}`)).rows as {
    pk: string;
  }[];
  return new Set(rows.map((row) => JSON.stringify(JSON.parse(row.pk))));
}

/** Runs `fn` in a platform transaction on a plain database. */
export async function platformTransaction<R>(
  db: CorePlatformDatabase,
  runtime: TrustRuntime,
  fn: (tx: Transaction) => Promise<R>,
  config?: Parameters<CorePlatformDatabase["transaction"]>[1],
): Promise<R> {
  const keys = await runtime.keys();
  const signed: { key: string; seq: number }[] = [];
  const result = await db.transaction(async (tx) => {
    // So code given only the transaction still finds this database's keys (verify.ts, keysOf).
    Object.defineProperty(tx, TRUSTED, { value: runtime, configurable: true });
    Object.defineProperty(tx, SIGNED, { value: signed, configurable: true });
    await tx.execute(sql`select set_config('core_platform.trust', 'on', true)`);
    await tx.execute(sql.raw(TOUCHED_TABLE_SQL));
    const value = await active.run(tx, () => fn(tx));
    await sealTouched(tx, keys);
    return value;
  }, config);
  // Committed: this instance remembers the counters it signed, to notice a database put back from before them.
  if (signed.length) {
    const identity = await databaseIdentity(db);
    for (const { key, seq } of signed) seenFile().record(keys, identity, key, seq);
  }
  return result;
}

const SIGNED = Symbol.for("core-platform.signed-states");

/**
 * An `insert`, `update` or `delete` on a sealed table, made outside a transaction. It records the builder calls and
 * runs them in a platform transaction when awaited.
 */
function deferredWrite(
  db: CorePlatformDatabase,
  runtime: TrustRuntime,
  method: "insert" | "update" | "delete",
  table: SealedTable,
  drizzleTable: unknown,
): unknown {
  const calls: [PropertyKey, unknown[]][] = [];
  const build = (base: Queryable) =>
    calls.reduce<unknown>(
      (builder, [name, args]) => (builder as Record<PropertyKey, (...a: unknown[]) => unknown>)[name]?.(...args),
      (base[method] as (t: unknown) => unknown).call(base, drizzleTable),
    );
  const run = (): Promise<unknown> => {
    if (method === "update" && setsOnlyExcluded(table, calls)) return Promise.resolve(build(db));
    return platformTransaction(db, runtime, async (tx) => await (build(tx) as Promise<unknown>));
  };
  const proxy: unknown = new Proxy(() => undefined, {
    get(_target, property) {
      if (property === "then") {
        return (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
          run().then(resolve, reject);
      }
      if (property === "catch") return (reject: (reason: unknown) => unknown) => run().catch(reject);
      if (property === "finally") return (after: () => void) => run().finally(after);
      if (property === "execute") return () => run();
      if (property === Symbol.toStringTag) return "SealedWrite";
      if (property === "toSQL" || property === "prepare" || property === "getSQL") {
        throw new Error(
          `core-platform: ${String(property)}() isn't supported on a write to a sealed table outside a transaction`,
        );
      }
      return (...args: unknown[]) => {
        calls.push([property, args]);
        return proxy;
      };
    },
  });
  return proxy;
}

function setsOnlyExcluded(table: SealedTable, calls: [PropertyKey, unknown[]][]): boolean {
  const set = calls.find(([name]) => name === "set");
  const values = set?.[1][0];
  if (!values || typeof values !== "object") return false;
  const keys = Object.keys(values as Row);
  return keys.length > 0 && keys.every((key) => key in table.excluded);
}

type Touched = { tbl: string; pk: unknown[]; old: Row | null };
const RECORD_TABLE = "sealed_extension_tables";
type Change = { key: string; sign: 1 | -1; table: string; primaryKey: unknown[]; seal: string };

/** Seals every row this transaction touched, and updates the statements of the state keys they're under. */
export async function sealTouched(tx: Transaction, keys: KeyCache): Promise<void> {
  const touched = (await tx.execute(sql`delete from pg_temp.trust_touched returning tbl, pk, old`)).rows as Touched[];
  if (touched.length === 0) return;
  await assertTriggerFunction(tx);
  const isProtected = await protectedNow(tx);
  if (isProtected) {
    await assertSchema(tx);
    await assertUnderSeal(tx, keys, touched);
    await assertTableSchemas(tx, new Set(touched.map((entry) => entry.tbl)));
  }
  const changes: Change[] = [];
  const byTable = new Map<string, Touched[]>();
  for (const entry of touched) {
    const list = byTable.get(entry.tbl) ?? [];
    list.push(entry);
    byTable.set(entry.tbl, list);
  }
  for (const [name, entries] of byTable) {
    // A table this process's code doesn't declare may be one the installation has under seal (recorded-tables.ts).
    if (!sealedTableNamed(name)) await loadRecordedTables(tx, keys);
    const table = sealedTableNamed(name);
    if (!table) continue;
    const current = await readRows(
      tx,
      table,
      entries.map((entry) => entry.pk),
    );
    const updates: { primaryKey: unknown[]; seal: string }[] = [];
    for (const entry of entries) {
      if (entry.old) {
        const oldRow = rowFromColumns(table, entry.old);
        const check = checkSeal(keys, table, oldRow);
        if (check !== "ok" && isProtected) {
          throw new TamperError(
            `seal-${check}`,
            stateKeyOf(table, oldRow),
            name,
            `A ${name} record was changed outside core-platform before this change, so it wasn't saved.`,
          );
        }
        const oldKey = stateKeyOf(table, oldRow);
        if (oldKey && check === "ok") {
          changes.push({ key: oldKey, sign: -1, table: name, primaryKey: entry.pk, seal: oldRow.seal as string });
        }
      }
      const row = current.get(JSON.stringify(entry.pk));
      if (!row) continue;
      const seal = sealRow(keys, table, row);
      updates.push({ primaryKey: entry.pk, seal });
      const newKey = stateKeyOf(table, row);
      if (newKey) changes.push({ key: newKey, sign: 1, table: name, primaryKey: entry.pk, seal });
    }
    await writeSeals(tx, table, updates);
  }
  await applyChanges(tx, keys, changes, isProtected);
}

async function assertTriggerFunction(tx: Transaction) {
  const { rows } = await tx.execute(
    sql`select md5(prosrc) as hash, coalesce(array_to_string(proconfig, ','), '') as config
          from pg_proc where oid = 'core_platform.trust_touch()'::regprocedure`,
  );
  const found = rows[0] as { hash?: string; config?: string } | undefined;
  if (!TOUCH_FUNCTION_VERSIONS.some((known) => known.md5 === found?.hash && known.config === found.config)) {
    throw new TamperError(
      "trigger",
      null,
      null,
      "The database's sealing trigger isn't core-platform's own, so nothing was saved.",
    );
  }
}

/**
 * An extension's table takes records from the platform only once it's under seal (extension-tables.ts). Before that,
 * the records it already holds are in no statement, so a new one couldn't be told from them later.
 */
async function assertUnderSeal(tx: Transaction, keys: KeyCache, touched: Touched[]) {
  const names = new Set(touched.map((entry) => entry.tbl));
  const declared = declaredExtensionTables().filter((table) => names.has(table.name));
  if (declared.length === 0) return;
  const recorded = new Set((await loadRecordedTables(tx, keys)).recorded.map((row) => row.name));
  // The transaction that brings a table under seal records it and seals its records together.
  for (const entry of touched) {
    if (entry.tbl === RECORD_TABLE && entry.old === null) recorded.add(String(entry.pk[0]));
  }
  const missing = declared.find((table) => !recorded.has(table.name));
  if (missing) {
    throw new TamperError(
      "not-under-seal",
      null,
      missing.name,
      `${tableName(missing)} isn't under seal yet, so nothing was saved. ${joinedLater(missing.name) ? "Run `core-platform trust upgrade`." : "Run the migrate command of the extension it belongs to."}`,
    );
  }
}

/** An extension's sealed table has the triggers, rules, row policies and defaults its own migrations made. */
async function assertTableSchemas(tx: Transaction, names: Set<string>) {
  for (const name of names) {
    const table = sealedTableNamed(name);
    if (!table?.schemaFingerprint) continue;
    if ((await tableFingerprint(tx as never, table.schema, table.name)) !== table.schemaFingerprint) {
      throw new TamperError(
        "schema-changed",
        null,
        name,
        `A trigger, rule, row policy or default of ${tableName(table)} isn't the one its migrations made. Nothing was saved.`,
      );
    }
  }
}

const schemaChecked = new WeakSet<object>();

/** Once per transaction: the schema is the one the platform's migrations made (schema-guard.ts). */
async function assertSchema(tx: Transaction) {
  if (schemaChecked.has(tx as object)) return;
  const problem = await schemaProblem(tx as never);
  if (problem) {
    throw new TamperError(`schema-${problem.reason}`, null, null, `${problem.detail} Nothing was saved.`);
  }
  schemaChecked.add(tx as object);
}

async function protectedNow(tx: Queryable): Promise<boolean> {
  return installationProtected(tx as never);
}

function primaryKeyCondition(table: SealedTable, primaryKey: unknown[]) {
  const conditions = table.primaryKey.map((property, index) => eq(table.columns[property] as never, primaryKey[index]));
  return conditions.length === 1 ? conditions[0] : and(...conditions);
}

/** The current rows for some primary keys, keyed by their canonical primary key. */
async function readRows(tx: Queryable, table: SealedTable, primaryKeys: unknown[][]): Promise<Map<string, Row>> {
  const rows = new Map<string, Row>();
  const keyOf = (row: Row) =>
    JSON.stringify(
      table.primaryKey.map((property) => canonicalColumnValue(table.columns[property] as never, row[property])),
    );
  if (table.primaryKey.length === 1) {
    const property = table.primaryKey[0] as string;
    for (let start = 0; start < primaryKeys.length; start += 500) {
      const batch = primaryKeys.slice(start, start + 500).map((key) => key[0]);
      const found = (await tx
        .select()
        .from(table.table as never)
        .where(inArray(table.columns[property] as never, batch as never[]))) as Row[];
      for (const row of found) rows.set(keyOf(row), row);
    }
  } else {
    for (const key of primaryKeys) {
      const found = (await tx
        .select()
        .from(table.table as never)
        .where(primaryKeyCondition(table, key))) as Row[];
      for (const row of found) rows.set(keyOf(row), row);
    }
  }
  return rows;
}

/** Primary key types a batch of seals can match on as text cast back to the column's type. */
const BATCHED_KEY_TYPES = new Set(["uuid", "text", "integer", "bigint"]);

async function writeSeals(tx: Queryable, table: SealedTable, updates: { primaryKey: unknown[]; seal: string }[]) {
  const seal = table.columns.seal;
  if (!seal) throw new Error(`${table.name} has no seal column`);
  const [property, ...rest] = table.primaryKey;
  const column = property === undefined ? undefined : (table.columns[property] as PgColumn | undefined);
  if (column && rest.length === 0 && BATCHED_KEY_TYPES.has(column.getSQLType())) {
    // One statement a batch: a large write, such as a group of a thousand members, seals in a few round trips.
    const target = sql`${sql.identifier(table.schema)}.${sql.identifier(table.name)}`;
    for (let start = 0; start < updates.length; start += 1000) {
      const values = sql.join(
        updates.slice(start, start + 1000).map((update) => sql`(${String(update.primaryKey[0])}, ${update.seal})`),
        sql`, `,
      );
      await tx.execute(
        sql`update ${target} as t set ${sql.identifier(seal.name)} = v.seal from (values ${values}) as v(pk, seal)
             where t.${sql.identifier(column.name)} = v.pk::${sql.raw(column.getSQLType())}`,
      );
    }
    return;
  }
  for (const update of updates) {
    await tx
      .update(table.table as never)
      .set({ seal: update.seal } as never)
      .where(primaryKeyCondition(table, update.primaryKey));
  }
}

type StateRow = { key: string; seq: number; digest: string | null; statement: string | null };

async function lockState(tx: Queryable, key: string): Promise<StateRow | undefined> {
  const [row] = await tx
    .select({
      key: authzVersions.key,
      seq: authzVersions.seq,
      digest: authzVersions.digest,
      statement: authzVersions.statement,
    })
    .from(authzVersions)
    .where(eq(authzVersions.key, key))
    .for("update");
  return row;
}

async function applyChanges(tx: Queryable, keys: KeyCache, changes: Change[], isProtected: boolean) {
  const byKey = new Map<string, Change[]>();
  for (const change of changes) {
    const list = byKey.get(change.key) ?? [];
    list.push(change);
    byKey.set(change.key, list);
  }
  // A fixed order, so two transactions changing the same keys can't deadlock on them.
  for (const key of [...byKey.keys()].sort()) {
    const state = await lockState(tx, key);
    let version = statementVersion(state?.statement) ?? keys.current.version;
    let digest: string;
    const check: SealCheck = state ? checkStatement(keys, state.statement, key, state.seq, state.digest) : "missing";
    if (check === "ok" && state?.digest) {
      digest = state.digest;
      for (const change of byKey.get(key) ?? []) {
        const element = digestElement(keys, version, change.table, change.primaryKey, change.seal);
        digest = change.sign === 1 ? addDigest(digest, element) : subtractDigest(digest, element);
      }
    } else if (check === "missing") {
      // A new key, or one from before the installation was protected: count every row under it, each of which
      // must verify once the installation is protected. The rows include this transaction's own, sealed above.
      version = keys.current.version;
      digest = await computeDigest(tx, keys, key, version, isProtected);
      if (isProtected) {
        // Once protected, a key's statement is never removed: a key that had one, or has rows this transaction
        // didn't write, lost it to someone else. Signing what's there now would approve whatever they changed.
        let own = ZERO_DIGEST;
        for (const change of byKey.get(key) ?? []) {
          if (change.sign === 1)
            own = addDigest(own, digestElement(keys, version, change.table, change.primaryKey, change.seal));
        }
        if ((state?.seq ?? 0) > 0 || digest !== own) {
          throw new TamperError(
            "statement-missing",
            key,
            null,
            `The signed state of ${key} is missing, so nothing was saved.`,
          );
        }
      }
    } else {
      throw new TamperError(
        `statement-${check}`,
        key,
        null,
        `The signed state of ${key} doesn't verify, so nothing was saved.`,
      );
    }
    const seq = (state?.seq ?? 0) + 1;
    const statement = signStatement(keys, version, key, seq, digest);
    ((tx as { [SIGNED]?: { key: string; seq: number }[] })[SIGNED] ?? []).push({ key, seq });
    await tx
      .insert(authzVersions)
      .values({ key, version: 1, seq, digest, statement })
      .onConflictDoUpdate({
        target: authzVersions.key,
        // `version` is left alone: the database's own triggers bump it when what decides access changes, and the
        // authorization snapshot is cached by it. A cache of the verified state also checks `seq`.
        set: { seq, digest, statement, updatedAt: sql`now()` },
      });
  }
}

/**
 * Recomputes a state key's digest from every row under it. With `strict`, a row whose seal doesn't verify is a
 * TamperError; without, it's left out and reported.
 */
export async function computeDigest(
  tx: Queryable,
  keys: KeyCache,
  key: string,
  version: number,
  strict: boolean,
  failures: { table: string; primaryKey: unknown[]; check: SealCheck }[] = [],
): Promise<string> {
  let digest = ZERO_DIGEST;
  // Tables under seal that this process's code doesn't declare count too (recorded-tables.ts).
  await loadRecordedTables(tx, keys);
  const present = await presentTables(tx as never);
  for (const table of SEALED_TABLES) {
    const condition = keyCondition(table, key);
    if (!condition || !present.has(tableName(table))) continue;
    const rows = (await tx
      .select()
      .from(table.table as never)
      .where(condition)) as Row[];
    for (const row of rows) {
      const check = checkSeal(keys, table, row);
      const primaryKey = primaryKeyOf(table, row).map((value, index) =>
        canonicalColumnValue(table.columns[table.primaryKey[index] as string] as never, value),
      );
      if (check !== "ok") {
        if (strict) {
          throw new TamperError(
            `seal-${check}`,
            key,
            table.name,
            `A ${table.name} record under ${key} wasn't written by core-platform, so nothing was saved.`,
          );
        }
        failures.push({ table: table.name, primaryKey, check });
        continue;
      }
      digest = addDigest(digest, digestElement(keys, version, table.name, primaryKey, row.seal as string));
    }
  }
  return digest;
}
