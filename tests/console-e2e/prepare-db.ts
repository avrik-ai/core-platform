/**
 * Creates a fresh database for the console end-to-end tests before the console starts, and prepares it as a
 * deployment would: the platform's migrations, then the notes module's, then the platform seed and the example seed
 * (feature 007, research R16). The web server command in playwright.config.ts runs this first.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { exampleSetup, seedExample, seedLarge } from "../../examples/console/seed";
import { migrateNotes } from "../../examples/modules/notes/migrate";
import { migrateCorePlatform } from "../../src/db/migrate";
import { seedDemoData } from "../../src/db/seed";
import { createTrustRuntime } from "../../src/server/trust/runtime";
import { upgradeTrust } from "../../src/server/trust/upgrade";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const url = new URL(process.env.DATABASE_URL ?? "");
const name = url.pathname.slice(1);
if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`Unexpected database name: ${name}`);
const admin = new URL(url);
admin.pathname = "/postgres";

const client = new pg.Client({ connectionString: admin.toString() });
await client.connect();
await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
await client.query(`CREATE DATABASE ${name}`);
await client.end();

const pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
const db = drizzle(pool);
await migrateCorePlatform(db);
await migrateNotes(db);
// Feature 013: the seed makes one org for a single-org run and several for a multi-org one.
const env = {
  CORE_PLATFORM_ALLOW_SEED: "true",
  NODE_ENV: "test",
  CORE_PLATFORM_ORG_MODE: process.env.CORE_PLATFORM_ORG_MODE ?? "multi",
};
await seedDemoData(db as never, {
  env,
  migrationsFolder: fileURLToPath(new URL("../../src/db/migrations", import.meta.url)),
});
const setup = await exampleSetup(db as never);
await seedExample(db as never, setup, env);
// The palette timing needs a person with 1,000 Apps (timings.spec.ts, SC-006).
if (process.env.CONSOLE_E2E_TIMINGS) await seedLarge(db as never, setup, env);
// Protected as a deployment would be after seeding (docs/security.md), with the key the console runs with.
await upgradeTrust(db as never, createTrustRuntime());
await pool.end();

if (process.env.CORE_PLATFORM_MAIL_FILE) writeFileSync(process.env.CORE_PLATFORM_MAIL_FILE, "");
console.log(`prepare-db: migrated and seeded ${name}`);
