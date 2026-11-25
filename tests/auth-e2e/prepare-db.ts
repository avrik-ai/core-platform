/**
 * Creates a fresh database for the authentication E2E tests and migrates it, before the test app starts. The web
 * server command in playwright.config.ts runs this first, so the order doesn't depend on Playwright's setup order. It
 * also syncs the built-in roles, as a product's deploy step does (004 research R7).
 */
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { migrateCorePlatform } from "../../src/db/migrate";
import { syncBuiltIns } from "../../src/server/authz/builtins";
import { buildDefinition } from "../../src/server/authz/schema";
import { trustedDatabase } from "../../src/server/trust/database";
import { createTrustRuntime } from "../../src/server/trust/runtime";
import { upgradeTrust } from "../../src/server/trust/upgrade";
import { demoModule, paidModule } from "../auth-app/lib/demo-module";
import { writeFileSync } from "node:fs";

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

const pool = new pg.Pool({ connectionString: url.toString(), max: 2 });
await migrateCorePlatform(drizzle(pool));
// The deploy step products run after migrating (docs/authz.md): the built-in roles for the console's modules.
await syncBuiltIns(trustedDatabase(drizzle(pool) as never) as never, buildDefinition([demoModule, paidModule]));
// Protected as a deployment would be (docs/security.md), with the key the test app runs with.
await upgradeTrust(drizzle(pool) as never, createTrustRuntime());
await pool.end();

if (process.env.CORE_PLATFORM_MAIL_FILE) writeFileSync(process.env.CORE_PLATFORM_MAIL_FILE, "");
console.log(`prepare-db: migrated ${name}`);
