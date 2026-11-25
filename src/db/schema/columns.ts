/**
 * Column and constraint helpers shared by every platform table (specs/002-database-schema-migrations/data-model.md,
 * "Shared conventions"). Column names are always explicit snake_case (research R4).
 */
import { type SQL, sql } from "drizzle-orm";
import { check, type PgColumn, pgSchema, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { newId } from "../ids";
import { CORE_PLATFORM_SCHEMA } from "./constants";

export const corePlatform = pgSchema(CORE_PLATFORM_SCHEMA);

/** A UUIDv7 primary key with no database default (research R3). */
export const id = () => uuid("id").primaryKey().$defaultFn(newId);
export const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
/** Kept current by the set_updated_at trigger. */
export const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
/** NULL means the record isn't removed (research R9). */
export const removedAt = () => timestamp("removed_at", { withTimezone: true });

export const SLUG_PATTERN = "^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$";
const MODULE_ID_PATTERN = "^[a-z][a-z0-9-]{0,62}$";

function literal(value: string): SQL {
  return sql.raw(`'${value.replaceAll("'", "''")}'`);
}

/** 1 to `max` characters after trimming, with no control characters. */
export function nameCheck(name: string, column: PgColumn, max = 200) {
  return check(
    name,
    sql`char_length(btrim(${column})) between 1 and ${sql.raw(String(max))} and ${column} !~ '[[:cntrl:]]'`,
  );
}

/** NULL, or at most `max` characters. */
export function maxLengthCheck(name: string, column: PgColumn, max: number, min = 0) {
  const length = sql`char_length(${column}) between ${sql.raw(String(min))} and ${sql.raw(String(max))}`;
  return check(name, column.notNull ? length : sql`${column} is null or (${length})`);
}

export function slugCheck(name: string, column: PgColumn) {
  return check(name, sql`${column} ~ ${literal(SLUG_PATTERN)}`);
}

export function moduleIdCheck(name: string, column: PgColumn) {
  return check(name, sql`${column} ~ ${literal(MODULE_ID_PATTERN)}`);
}

export function oneOfCheck(name: string, column: PgColumn, values: readonly string[]) {
  return check(name, sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`);
}

export function jsonTypeCheck(name: string, column: PgColumn, type: "array" | "object") {
  return check(name, sql`jsonb_typeof(${column}) = ${literal(type)}`);
}

/** A sealed record's seal: a keyed hash over its fields, written only by the platform (src/server/trust/seal.ts). */
export const seal = () => text("seal");
