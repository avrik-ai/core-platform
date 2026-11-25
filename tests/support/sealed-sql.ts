/**
 * For the end-to-end suites: a small local server that runs SQL as the platform does, sealing the rows it writes
 * (src/server/trust/database.ts). Their test processes can't load the platform's server modules, which run only on
 * the server, so their `sql()` helpers send writes here. playwright.config.ts starts it beside the console, on
 * `SEALED_SQL_PORT`. POST /sql with { url, text, values } answers the rows as JSON.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { sealTouched } from "../../src/server/trust/database";
import { defaultTrustRuntime } from "../../src/server/trust/runtime";
import { TOUCHED_TABLE_SQL } from "../../src/server/trust/triggers";
import { createServer } from "node:http";

const pools = new Map<string, pg.Pool>();

async function run(url: string, text: string, values: unknown[]) {
  let pool = pools.get(url);
  if (!pool) {
    pool = new pg.Pool({ connectionString: url, max: 2 });
    pools.set(url, pool);
  }
  const keys = await defaultTrustRuntime().keys();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("select set_config('core_platform.trust', 'on', true)");
    await client.query(TOUCHED_TABLE_SQL);
    const result = await client.query(text, values);
    await sealTouched(drizzle(client) as never, keys);
    await client.query("COMMIT");
    return result.rows;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const server = createServer((request, response) => {
  if (request.method === "GET" && request.url === "/ready") {
    response.end("ok");
    return;
  }
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    const { url, text, values } = JSON.parse(body || "{}") as { url: string; text: string; values: unknown[] };
    run(url, text, values ?? []).then(
      (rows) => {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(rows));
      },
      (error: unknown) => {
        response.statusCode = 500;
        response.end(error instanceof Error ? error.message : String(error));
      },
    );
  });
});

server.listen(Number(process.env.SEALED_SQL_PORT ?? 0), "127.0.0.1");
