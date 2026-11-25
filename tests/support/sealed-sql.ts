/**
 * Runs one SQL statement as the platform does, sealing the rows it writes (src/server/trust/database.ts), and prints
 * its rows as JSON. The end-to-end suites' `sql()` helpers run this for their writes: their test processes can't
 * load the platform's server modules, which run only on the server. Input on stdin: { url, text, values }.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { sealTouched } from "../../src/server/trust/database";
import { defaultTrustRuntime } from "../../src/server/trust/runtime";
import { TOUCHED_TABLE_SQL } from "../../src/server/trust/triggers";
import { readFileSync } from "node:fs";

const { url, text, values } = JSON.parse(readFileSync(0, "utf8")) as { url: string; text: string; values: unknown[] };
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const keys = await defaultTrustRuntime().keys();
  await client.query("BEGIN");
  await client.query("select set_config('core_platform.trust', 'on', true)");
  await client.query(TOUCHED_TABLE_SQL);
  const result = await client.query(text, values);
  await sealTouched(drizzle(client) as never, keys);
  await client.query("COMMIT");
  process.stdout.write(JSON.stringify(result.rows));
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  process.stderr.write(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await client.end();
}
