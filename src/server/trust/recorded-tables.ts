/**
 * The sealed tables outside the platform's own, as the installation records them (`sealed_extension_tables`). The
 * record holds each table's shape, so a process that loads no extension, such as the operator's commands, still
 * counts that table's records in their statements and checks their seals. Each record is itself sealed, under the
 * installation's statement: one that doesn't verify is never used.
 */
import "server-only";

import { getTableColumns } from "drizzle-orm";
import {
  bigint,
  boolean,
  integer,
  jsonb,
  type PgColumn,
  type PgTable,
  pgSchema,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

import { type SealedTableRecord, sealedExtensionTables } from "../../db/schema/trust";
import {
  keyedPrefixAllowed,
  presentTables,
  registerRecordedTable,
  type SealedTable,
  type SealScope,
  sealedTableFor,
  sealedTableNamed,
  tableName,
} from "./registry";
import { checkSeal, type KeyCache } from "./seal";

type Queryable = Parameters<typeof presentTables>[0] & {
  select: () => { from: (table: PgTable) => Promise<unknown[]> };
};

export type RecordedTable = typeof sealedExtensionTables.$inferSelect;

const SCOPES: SealScope[] = [
  "org",
  "org-self",
  "org-or-builtins",
  "org-or-install",
  "org-or-cred",
  "install",
  "cred-user",
  "cred-owner",
  "keyed",
  "none",
];

/** The column types a recorded table can be rebuilt from. Their canonical forms are the ones canonical.ts gives them. */
const BUILDERS: Record<string, (name: string, timeZone: boolean) => unknown> = {
  PgUUID: (name) => uuid(name),
  PgText: (name) => text(name),
  PgVarchar: (name) => varchar(name),
  PgBoolean: (name) => boolean(name),
  PgInteger: (name) => integer(name),
  PgBigInt53: (name) => bigint(name, { mode: "number" }),
  PgJsonb: (name) => jsonb(name),
  PgTimestamp: (name, timeZone) => timestamp(name, { withTimezone: timeZone }),
  PgTimestampString: (name, timeZone) => timestamp(name, { withTimezone: timeZone, mode: "string" }),
};

/** A sealed table's shape, for the record. Throws for a column type the record can't hold. */
export function recordOf(table: SealedTable): SealedTableRecord {
  const columns = Object.entries(table.columns).map(([property, column]) => {
    if (!BUILDERS[column.columnType]) {
      throw new Error(
        `core-platform: ${table.name}.${column.name} is a ${column.columnType}, which a sealed extension table can't hold`,
      );
    }
    const timeZone = (column as { withTimezone?: boolean }).withTimezone;
    return {
      property,
      name: column.name,
      type: column.columnType,
      ...(column.columnType.startsWith("PgTimestamp") ? { timeZone: timeZone === true } : {}),
    };
  });
  return {
    columns,
    primaryKey: [...table.primaryKey],
    excluded: Object.keys(table.excluded).sort(),
    scope: table.scope,
    restricts: table.restricts,
    ...(table.orgProperty ? { orgProperty: table.orgProperty } : {}),
    ...(table.stateKey ? { stateKey: { ...table.stateKey } } : {}),
  };
}

/** A sealed table rebuilt from its record, or null when the record isn't one this version can read. */
export function tableFromRecord(row: RecordedTable): SealedTable | null {
  const record = row.definition;
  if (!record || !Array.isArray(record.columns) || !SCOPES.includes(record.scope as SealScope)) return null;
  const shape: Record<string, unknown> = {};
  for (const column of record.columns) {
    const build = BUILDERS[column.type];
    if (!build || typeof column.property !== "string" || typeof column.name !== "string") return null;
    shape[column.property] = build(column.name, column.timeZone === true);
  }
  const table = pgSchema(row.schema).table(row.name, shape as never) as unknown as PgTable;
  const columns = getTableColumns(table) as Record<string, PgColumn>;
  const excluded = Object.fromEntries((record.excluded ?? []).map((property) => [property, "as recorded"]));
  const properties = Object.keys(columns);
  if (!record.primaryKey?.length || !record.primaryKey.every((property) => properties.includes(property))) return null;
  if (!columns.seal) return null;
  const stateKey = record.stateKey;
  if (
    record.scope === "keyed" &&
    !(
      typeof stateKey?.prefix === "string" &&
      keyedPrefixAllowed(stateKey.prefix) &&
      typeof stateKey.property === "string" &&
      properties.includes(stateKey.property)
    )
  ) {
    return null;
  }
  return {
    table,
    excluded,
    scope: record.scope as SealScope,
    restricts: record.restricts === true,
    ...(record.orgProperty ? { orgProperty: record.orgProperty } : {}),
    ...(record.scope === "keyed" && stateKey
      ? { stateKey: { prefix: stateKey.prefix, property: stateKey.property } }
      : {}),
    name: row.name,
    schema: row.schema,
    primaryKey: [...record.primaryKey],
    sealed: properties.filter((property) => property !== "seal" && !(property in excluded)),
    columns,
    byColumnName: Object.fromEntries(Object.entries(columns).map(([property, column]) => [column.name, property])),
  };
}

/**
 * Reads the record, and registers every table in it that this process's code doesn't declare. Records that don't
 * verify are returned apart and never registered: the statement they're under then doesn't add up, which locks it.
 */
export async function loadRecordedTables(
  db: unknown,
  keys: KeyCache,
): Promise<{ recorded: RecordedTable[]; unverified: RecordedTable[] }> {
  const own = sealedTableFor(sealedExtensionTables) as SealedTable;
  const queryable = db as Queryable;
  if (!(await presentTables(queryable)).has(tableName(own))) return { recorded: [], unverified: [] };
  const rows = (await queryable.select().from(sealedExtensionTables)) as RecordedTable[];
  const recorded: RecordedTable[] = [];
  const unverified: RecordedTable[] = [];
  for (const row of rows) {
    if (checkSeal(keys, own, row) !== "ok") {
      unverified.push(row);
      continue;
    }
    const table = sealedTableNamed(row.name) ?? tableFromRecord(row);
    if (!table) {
      unverified.push(row);
      continue;
    }
    recorded.push(row);
    registerRecordedTable(table);
  }
  return { recorded, unverified };
}
