/**
 * `pnpm db:migrate`: the notes module's migrations, run after the platform's (`core-platform migrate`), as a product's
 * deploy step does (docs/database.md, "Deploying"). Compose runs it as the product-migrate task, never at startup.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import { fileURLToPath } from "node:url";

export const NOTES_MIGRATIONS = fileURLToPath(new URL("./migrations", import.meta.url));

export async function migrateNotes(db: ReturnType<typeof drizzle>) {
  await migrate(db, {
    migrationsFolder: NOTES_MIGRATIONS,
    migrationsSchema: "notes",
    migrationsTable: "__notes_migrations",
  });
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("Set DATABASE_URL.");
    process.exit(2);
  }
  const pool = new pg.Pool({ connectionString: url });
  try {
    await migrateNotes(drizzle(pool));
    console.log("notes: migrated");
  } finally {
    await pool.end();
  }
}
