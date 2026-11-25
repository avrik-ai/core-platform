/**
 * The canonical form of a sealed row: the same bytes whether the row came from a Drizzle select (JavaScript values,
 * keyed by property name) or from a database trigger's `to_jsonb(OLD)` (JSON values, keyed by column name).
 * Timestamps become milliseconds since the epoch, because that's the precision the platform reads them at.
 */
import "server-only";

import type { Column } from "drizzle-orm";

export type CanonicalValue = null | boolean | number | string | CanonicalValue[] | { [key: string]: CanonicalValue };

/** Stable JSON: object keys sorted, no whitespace. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) out[key] = sortKeys(entry);
    }
    return out;
  }
  return value;
}

/** One column's value in canonical form, from either source. */
export function canonicalColumnValue(column: Column, value: unknown): CanonicalValue {
  if (value === null || value === undefined) return null;
  switch (column.columnType) {
    case "PgTimestamp":
    case "PgTimestampString": {
      const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
      if (Number.isNaN(ms)) throw new TypeError(`${column.name} holds a timestamp that can't be read`);
      return ms;
    }
    case "PgJsonb":
    case "PgJson":
      return sortKeys(
        typeof value === "string" && column.columnType === "PgJson" ? JSON.parse(value) : value,
      ) as CanonicalValue;
    case "PgBigInt53":
    case "PgInteger":
    case "PgSmallInt":
    case "PgSerial":
      return typeof value === "number" ? value : Number(value);
    case "PgBigInt64":
    case "PgNumeric":
      return String(value);
    case "PgBoolean":
      return typeof value === "boolean" ? value : value === "true" || value === "t";
    case "PgArray":
      return (value as unknown[]).map((item) => (item === null ? null : (item as CanonicalValue)));
    default:
      if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
      return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
        ? value
        : (sortKeys(value) as CanonicalValue);
  }
}
