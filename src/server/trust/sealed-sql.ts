/**
 * SQL against core-platform's tables, sealed as the platform's own writes are (docs/security.md, "Writing with SQL").
 * For test fixtures, and for data an operator who holds the installation key means to accept as written. The
 * platform's checks on who may change what don't apply to it, so nothing a request reaches calls it.
 */
import "server-only";

import { drizzle } from "drizzle-orm/node-postgres";
import type pg from "pg";

import type { CorePlatformDatabase } from "../../db/migrate";
import { platformTransaction } from "./database";
import type { KeyProvider } from "./keys";
import { createTrustRuntime, defaultTrustRuntime, type TrustRuntime } from "./runtime";

export type SealedQuery = <Row extends Record<string, unknown> = Record<string, unknown>>(
  text: string,
  values?: unknown[],
) => Promise<Row[]>;

const runtimes = new WeakMap<KeyProvider, TrustRuntime>();

/**
 * Runs `run` in one transaction, sealing every access record its SQL writes with the installation key, from `keys`
 * or, by default, the environment's settings. It commits only if `run` resolves.
 */
export async function withSealedSql<T>(
  pool: pg.Pool,
  run: (query: SealedQuery) => Promise<T>,
  options: { keys?: KeyProvider } = {},
): Promise<T> {
  let runtime = defaultTrustRuntime();
  if (options.keys) {
    runtime = runtimes.get(options.keys) ?? createTrustRuntime({ keys: options.keys });
    runtimes.set(options.keys, runtime);
  }
  const client = await pool.connect();
  try {
    const db = drizzle(client) as unknown as CorePlatformDatabase;
    return await platformTransaction(db, runtime, () =>
      run(async (text, values) => (await client.query(text, values)).rows),
    );
  } finally {
    client.release();
  }
}
