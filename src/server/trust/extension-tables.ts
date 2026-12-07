/**
 * Bringing an extension's sealed tables under seal (docs/security.md). On an installation that isn't protected yet,
 * `trust upgrade` seals them with everything else. On a protected one, a table the installation hasn't recorded is
 * sealed here once, with the records it holds then, and recorded; after that, a record of it without a valid seal was
 * put there outside the platform and is never sealed as it is.
 */
import "server-only";

import { sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { sealedExtensionTables } from "../../db/schema/trust";
import { canonicalJson } from "./canonical";
import { trustedDatabase } from "./database";
import { installationProtected } from "./protection";
import { loadRecordedTables, recordOf } from "./recorded-tables";
import {
  declaredExtensionTables,
  describeTable,
  joinedLater,
  presentTables,
  registerSealedTables,
  type SealedTable,
  type SealedTableDefinition,
  tableName,
} from "./registry";
import { defaultTrustRuntime, type TrustRuntime } from "./runtime";
import { tableFingerprint } from "./schema-guard";
import type { KeyCache } from "./seal";
import { loadVerifiedState } from "./state";

/** Raised when extension tables can't be brought under seal, or aren't yet. The message is for the operator. */
export class ExtensionTablesError extends Error {
  override name = "ExtensionTablesError";
}

export type ExtensionTableStatus = {
  /** Declared by this process's code and in the database, but not under seal yet. */
  pending: SealedTable[];
  /** Under seal with a shape other than the one the code declares now. */
  changed: string[];
  /** Recorded as under seal by a record that doesn't verify. */
  unverified: string[];
  /** Whose triggers, rules, row policies or defaults aren't the ones the code says its migrations made. */
  altered: string[];
  /** Every table under seal, declared here or not. */
  recorded: string[];
};

export async function extensionTableStatus(db: CorePlatformDatabase, keys: KeyCache): Promise<ExtensionTableStatus> {
  const { recorded, unverified } = await loadRecordedTables(db, keys);
  const byName = new Map(recorded.map((row) => [row.name, row]));
  const present = await presentTables(db as never);
  const pending: SealedTable[] = [];
  const changed: string[] = [];
  const altered: string[] = [];
  for (const table of declaredExtensionTables()) {
    // A table its extension's migrations haven't made yet has no records to seal.
    if (!present.has(tableName(table))) continue;
    if (
      table.schemaFingerprint &&
      (await tableFingerprint(db as never, table.schema, table.name)) !== table.schemaFingerprint
    ) {
      altered.push(tableName(table));
    }
    const row = byName.get(table.name);
    if (!row) pending.push(table);
    else if (row.schema !== table.schema || canonicalJson(row.definition) !== canonicalJson(recordOf(table))) {
      changed.push(tableName(table));
    }
  }
  return {
    pending,
    changed,
    altered,
    unverified: unverified.map((row) => `${row.schema}.${row.name}`),
    recorded: recorded.map((row) => `${row.schema}.${row.name}`),
  };
}

const list = (names: string[]) => names.join(", ");

/**
 * What brings tables under seal, as the operator's message: an extension's migrate command, or for the platform's own
 * tables that joined the seal later, `core-platform trust upgrade`.
 */
export function sealCommand(tables: SealedTable[]): string {
  const names = tables.map(tableName);
  const own = tables.every((table) => joinedLater(table.name));
  const subject = `${list(names)} ${names.length === 1 ? "isn't" : "aren't"} under seal yet.`;
  return own
    ? `${subject} Run \`core-platform trust upgrade\` to bring ${names.length === 1 ? "it" : "them"} under seal with the records ${names.length === 1 ? "it holds" : "they hold"}.`
    : `${subject} Run the migrate command of the extension ${names.length === 1 ? "it belongs" : "they belong"} to.`;
}

/** Why the tables' record can't be relied on, or null. Tables still to seal aren't a problem here. */
export function extensionTablesProblem(status: ExtensionTableStatus): string | null {
  if (status.unverified.length) {
    return `The record that ${list(status.unverified)} ${status.unverified.length === 1 ? "is" : "are"} under seal doesn't verify. Run \`core-platform trust verify install\`.`;
  }
  if (status.altered.length) {
    return `A trigger, rule, row policy or default of ${list(status.altered)} isn't the one its extension's migrations made. Run the extension's migrate command if it's behind; otherwise someone changed the table.`;
  }
  if (status.changed.length) {
    return `The columns of ${list(status.changed)} changed since ${status.changed.length === 1 ? "it" : "they"} came under seal, which this version of core-platform can't carry over.`;
  }
  return null;
}

/**
 * Seals the records of every declared table that isn't under seal yet, counts them in their statements, and records
 * the tables, in one transaction. On a protected installation the records are sealed as they are: what the tables
 * hold when they join is what the installation accepts. Before protection it only records them, since `trust upgrade`
 * seals everything then.
 */
export async function sealPendingTables(
  database: CorePlatformDatabase,
  runtime: TrustRuntime,
  log: (line: string) => void = () => undefined,
  options: { onlyEmpty?: boolean } = {},
): Promise<{ tables: string[]; sealed: number }> {
  const keys = await runtime.keys();
  const db = trustedDatabase(database, runtime);
  const status = await extensionTableStatus(db, keys);
  const problem = extensionTablesProblem(status);
  if (problem) throw new ExtensionTablesError(`${problem} Nothing was changed.`);
  if (status.pending.length === 0) return { tables: [], sealed: 0 };
  const isProtected = await installationProtected(db as never);
  if (isProtected) {
    // A record of a table removed with SQL would make the table look new, and what was put in it since look genuine.
    const install = await loadVerifiedState(db, keys, "install", { report: false });
    if (install.locked) {
      throw new ExtensionTablesError(
        `The installation's own records don't verify (${install.locked.check}), so no table was brought under seal. Run \`core-platform trust verify install\`.`,
      );
    }
  }
  let sealed = 0;
  let names: string[] = [];
  await db.transaction(async (tx) => {
    // One run at a time: a second one waits here, then finds the tables already under seal.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('core_platform.sealed_extension_tables'))`);
    const { pending } = await extensionTableStatus(tx as never, keys);
    names = pending.map(tableName);
    if (options.onlyEmpty) {
      // Recording an empty table accepts nothing; one that holds records waits for the operator's command.
      for (const table of pending) {
        const { rows } = await tx.execute(
          sql`select 1 from ${sql.identifier(table.schema)}.${sql.identifier(table.name)} limit 1`,
        );
        if (rows.length > 0) throw new ExtensionTablesError(`${sealCommand([table])} Nothing was changed.`);
      }
    }
    for (const table of pending) {
      if (isProtected) {
        // As if the platform had just written each record: the transaction seals them and adds them to their
        // statements before it commits (database.ts).
        const keyOf = sql.join(
          table.primaryKey.map((property) => sql`to_jsonb(t) -> ${table.columns[property]?.name as string}::text`),
          sql`, `,
        );
        const result = await tx.execute(
          sql`insert into pg_temp.trust_touched (tbl, pk, old)
              select ${table.name}::text, jsonb_build_array(${keyOf}), null
                from ${sql.identifier(table.schema)}.${sql.identifier(table.name)} t
              on conflict (tbl, pk) do nothing`,
        );
        sealed += result.rowCount ?? 0;
      }
      await tx
        .insert(sealedExtensionTables)
        .values({ name: table.name, schema: table.schema, definition: recordOf(table) });
    }
  });
  if (names.length === 0) return { tables: [], sealed: 0 };
  log(
    isProtected
      ? `brought ${list(names)} under seal, with ${sealed} record(s)`
      : `recorded ${list(names)} as sealed from the upgrade on`,
  );
  return { tables: names, sealed };
}

/**
 * For an extension's migrate command, after its migrations: brings its sealed tables under seal. `tables` are the
 * extension's `sealedTables`, for a command that builds no extension; tables an extension in this process already
 * declared count too. It reads the installation key as a console does. Throws ExtensionTablesError when it can't.
 */
export async function sealExtensionTables(options: {
  database: CorePlatformDatabase;
  tables?: readonly SealedTableDefinition[];
  log?: (line: string) => void;
}): Promise<{ tables: string[]; sealed: number }> {
  registerSealedTables(options.tables ?? []);
  return sealPendingTables(options.database, defaultTrustRuntime(), options.log);
}

/**
 * A sealed table's fingerprint, for its definition's `schemaFingerprint`: an extension's test computes it on a
 * database its migrations made, and fails when the definition's differs.
 */
export async function sealedTableFingerprint(options: {
  database: CorePlatformDatabase;
  table: SealedTableDefinition;
}): Promise<string> {
  const table = describeTable(options.table);
  return tableFingerprint(options.database as never, table.schema, table.name);
}
