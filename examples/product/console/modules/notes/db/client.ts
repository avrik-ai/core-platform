/** The notes module's own database connection. A product module owns its data access (constitution Principle IV). */
import "server-only";

import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

let database: ReturnType<typeof drizzle> | null = null;

/** Connects lazily, so importing the module (for instance during `next build`) opens nothing. */
export function notesDb() {
  database ??= drizzle(
    new pg.Pool({
      connectionString: process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/core_platform",
    }),
  );
  return database;
}
