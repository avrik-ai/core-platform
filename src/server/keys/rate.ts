/**
 * The per-key request limit (FR-013a, research R6): a fixed one-minute window in Postgres, one statement per request,
 * on the database's clock, so it holds across instances and on Lambda. Over the limit, the request is refused before
 * it's authorized, and only the refusal is counted, per hour. This module imports no Better Auth code, so the key
 * resolver can use it.
 */
import "server-only";

import { sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { KEY_RATE_PER_MINUTE } from "../../db/schema/constants";
import { RateLimitedError } from "../api/errors";

type Counted = { count: number; retry: number };

/**
 * Counts one request with a service account key, and throws RateLimitedError when it's over the limit, with the
 * seconds until the window ends.
 */
export async function consumeKeyRate(db: CorePlatformDatabase, keyId: string): Promise<void> {
  const result = (await db.execute(sql`
    insert into core_platform.api_key_rate as r (key_id, window_start, count)
    values (${keyId}, date_trunc('minute', now()), 1)
    on conflict (key_id) do update set
      count = case when r.window_start = excluded.window_start then r.count + 1 else 1 end,
      window_start = excluded.window_start
    returning r.count,
      ceil(extract(epoch from (r.window_start + interval '1 minute' - now())))::int as retry`)) as unknown as {
    rows: Counted[];
  };
  const row = result.rows[0];
  if (!row || Number(row.count) <= KEY_RATE_PER_MINUTE) return;
  await db.execute(sql`
    insert into core_platform.api_key_refusals as f (key_id, hour, count)
    values (${keyId}, date_trunc('hour', now()), 1)
    on conflict (key_id, hour) do update set count = f.count + 1`);
  throw new RateLimitedError(Math.max(1, Number(row.retry)));
}

/** Deletes rate and refusal rows older than 2 days, for the daily key check. Returns how many went. */
export async function cleanKeyRates(db: CorePlatformDatabase): Promise<number> {
  const rates = (await db.execute(
    sql`delete from core_platform.api_key_rate where window_start < now() - interval '2 days'`,
  )) as unknown as { rowCount: number | null };
  const refusals = (await db.execute(
    sql`delete from core_platform.api_key_refusals where hour < now() - interval '2 days'`,
  )) as unknown as { rowCount: number | null };
  return Number(rates.rowCount ?? 0) + Number(refusals.rowCount ?? 0);
}
