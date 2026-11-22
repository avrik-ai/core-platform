/**
 * A product's deploy script calling migrateCorePlatform through tsx (FR-022). test-consumer runs it against a port
 * with nothing listening, so it must load the package and then fail to connect.
 */
import { migrateCorePlatform } from "@avrik-ai/core-platform/db";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 5000 });
try {
  await migrateCorePlatform(drizzle(pool));
  console.log("deploy: migrated");
} catch (error) {
  const code = (error as { code?: string }).code;
  console.log(`deploy: ${code === "ECONNREFUSED" ? "connection refused" : `failed: ${String(error)}`}`);
  process.exitCode = code === "ECONNREFUSED" ? 0 : 1;
} finally {
  await pool.end();
}
