/**
 * Checking a sealed row before the platform uses it. A row that doesn't verify is treated as if it weren't there, and
 * raises a tamper alert (alerts.ts). The row checked is always the one the caller then uses: never a second read,
 * which a database could answer differently.
 */
import "server-only";

import type { CorePlatformDatabase } from "../../db/migrate";
import { recordTamper } from "./alerts";
import { canonicalColumnValue } from "./canonical";
import { trustRuntimeOf } from "./database";
import { type SealedTable, sealedTableFor, stateKeyOf } from "./registry";
import { defaultTrustRuntime } from "./runtime";
import { checkSeal, type KeyCache } from "./seal";

type Row = Record<string, unknown>;

/** The keyring of the runtime a database was wrapped with, or the process's default. */
export function keysOf(db: unknown): Promise<KeyCache> {
  return (trustRuntimeOf(db) ?? defaultTrustRuntime()).keys();
}

function tableOf(table: unknown): SealedTable {
  const sealed = sealedTableFor(table);
  if (!sealed) throw new Error("core-platform: that table isn't sealed");
  return sealed;
}

/**
 * Whether a full row of a sealed table verifies. A row that doesn't is reported once an hour, from `db`, without
 * failing the caller.
 */
export async function rowVerifies(
  db: CorePlatformDatabase,
  table: unknown,
  row: Row | null | undefined,
): Promise<boolean> {
  if (!row) return false;
  const sealed = tableOf(table);
  const keys = await keysOf(db);
  const check = checkSeal(keys, sealed, row);
  if (check === "ok") return true;
  recordTamper(db, {
    check: `seal-${check}`,
    table: sealed.name,
    stateKey: stateKeyOf(sealed, row),
    recordId: sealed.primaryKey
      .map((property) => String(canonicalColumnValue(sealed.columns[property] as never, row[property])))
      .join("/"),
  });
  return false;
}

/** The row when it verifies, or undefined. */
export async function verified<T extends Row>(db: CorePlatformDatabase, table: unknown, row: T | null | undefined) {
  return (await rowVerifies(db, table, row)) ? (row as T) : undefined;
}

/** The rows that verify, in order. */
export async function verifiedRows<T extends Row>(db: CorePlatformDatabase, table: unknown, rows: T[]): Promise<T[]> {
  const kept: T[] = [];
  for (const row of rows) if (await rowVerifies(db, table, row)) kept.push(row);
  return kept;
}
