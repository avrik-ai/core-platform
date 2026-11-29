/**
 * The CLI's database commands: `migrate`, `migrate status` and `seed`
 * (specs/002-database-schema-migrations/contracts/cli.md). Exit codes are public contract.
 */
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import {
  type CorePlatformDatabase,
  CorePlatformMigrationError,
  corePlatformMigrationStatus,
  migrateCorePlatform,
} from "../db/migrate.ts";
import { DEMO, SeedRefusedError, seedDemoData } from "../db/seed.ts";
import { EXIT_CODES } from "./db-usage.ts";

export { DB_USAGE, EXIT_CODES } from "./db-usage.ts";

export type DbCommand = {
  command: "migrate" | "migrate-status" | "seed";
  databaseUrl: string;
  lockTimeoutMs: number;
  ddlLockTimeoutMs: number;
};

export function parseDbArgs(args: string[], env: Record<string, string | undefined>): DbCommand | { error: string } {
  const [first, ...rest] = args;
  let command: DbCommand["command"];
  let options = rest;
  if (first === "seed") command = "seed";
  else if (first === "migrate" && rest[0] === "status") {
    command = "migrate-status";
    options = rest.slice(1);
  } else if (first === "migrate") command = "migrate";
  else return { error: `Unknown command: ${args.join(" ")}` };

  let databaseUrl = env.DATABASE_URL;
  let lockTimeoutMs = 60_000;
  let ddlLockTimeoutMs = 10_000;
  for (let index = 0; index < options.length; index++) {
    const option = options[index];
    const value = options[index + 1];
    if (option === "--database-url") {
      if (!value) return { error: "--database-url needs a connection string" };
      databaseUrl = value;
      index++;
    } else if (option === "--lock-timeout") {
      const seconds = Number(value);
      if (!value || !Number.isFinite(seconds) || seconds < 0)
        return { error: "--lock-timeout needs a number of seconds" };
      lockTimeoutMs = seconds * 1000;
      index++;
    } else if (option === "--ddl-lock-timeout") {
      const seconds = Number(value);
      if (!value || !Number.isFinite(seconds) || seconds < 0)
        return { error: "--ddl-lock-timeout needs a number of seconds" };
      ddlLockTimeoutMs = seconds * 1000;
      index++;
    } else {
      return { error: `Unknown option or argument: ${option}` };
    }
  }
  if (!databaseUrl) return { error: "No database: pass --database-url or set DATABASE_URL" };
  return { command, databaseUrl, lockTimeoutMs, ddlLockTimeoutMs };
}

export function exitCodeForError(error: unknown): number {
  if (error instanceof CorePlatformMigrationError) {
    if (error.code === "DATABASE_NEWER") return EXIT_CODES.databaseNewer;
    if (error.code === "LOCK_TIMEOUT") return EXIT_CODES.lockTimeout;
  }
  return EXIT_CODES.failed;
}

export type DbCliContext = {
  migrationsFolder: string;
  env: Record<string, string | undefined>;
  log: (message: string) => void;
  error: (message: string) => void;
};

async function migrateCommand(db: ReturnType<typeof drizzle>, command: DbCommand, context: DbCliContext) {
  const result = await migrateCorePlatform(db, {
    migrationsFolder: context.migrationsFolder,
    lockTimeoutMs: command.lockTimeoutMs,
    ddlLockTimeoutMs: command.ddlLockTimeoutMs,
  });
  if (result.status === "migrated") {
    context.log(`Applied ${result.applied.length} migrations: ${result.applied.join(", ")}`);
  } else {
    const status = await corePlatformMigrationStatus(db, { migrationsFolder: context.migrationsFolder });
    context.log(`core_platform is up to date (${status.applied.at(-1)})`);
  }
  await handoverNotice(db, context);
  return EXIT_CODES.ok;
}

/**
 * An upgrade from before single sign-on and provisioning left core-platform moves their tables, when they hold records,
 * to the `core_platform_handover` schema for the extension that adopts them. Until it does, or the schema is dropped,
 * connection secrets and provisioning token hashes stay there, in tables nothing manages.
 */
export async function handoverNotice(
  db: { execute: ReturnType<typeof drizzle>["execute"] },
  context: Pick<DbCliContext, "error">,
) {
  const { rows } = await db.execute(
    sql`select count(*)::int as tables from pg_tables where schemaname = 'core_platform_handover'`,
  );
  const tables = Number((rows[0] as { tables?: number } | undefined)?.tables ?? 0);
  if (tables === 0) return;
  context.error(
    `Warning: the schema core_platform_handover holds ${tables} table(s) of single sign-on and provisioning records from an earlier version, with connection secrets and token hashes. Run the migrate command of the extension that adopts them, or, if you no longer use them, back the schema up and drop it (docs/database.md, section 3).`,
  );
}

async function statusCommand(db: ReturnType<typeof drizzle>, context: DbCliContext) {
  const status = await corePlatformMigrationStatus(db, { migrationsFolder: context.migrationsFolder });
  context.log(`Applied: ${status.applied.length > 0 ? status.applied.join(", ") : "none"}`);
  context.log(`Pending: ${status.pending.length > 0 ? status.pending.join(", ") : "none"}`);
  await handoverNotice(db, context);
  if (status.newer) {
    context.error(`core_platform has ${status.newer.count} migration(s) from a newer version.`);
    return EXIT_CODES.databaseNewer;
  }
  return status.pending.length > 0 ? EXIT_CODES.pending : EXIT_CODES.ok;
}

export async function seedCommand(plain: CorePlatformDatabase, context: DbCliContext): Promise<number> {
  // Seeded records are sealed like any the platform writes, and a new installation is then protected (docs/security.md).
  const { trustedDatabase } = await import("../server/trust/database.ts");
  const { defaultTrustRuntime } = await import("../server/trust/runtime.ts");
  const runtime = defaultTrustRuntime();
  const db = trustedDatabase(plain, runtime);
  try {
    const { created } = await seedDemoData(db, { env: context.env, migrationsFolder: context.migrationsFolder });
    context.log(
      created > 0
        ? `Seeded demo org "${DEMO.orgSlug}", App "${DEMO.appSlug}" and user ${DEMO.email} (${created} new records)`
        : "Demo data already present (0 new records)",
    );
    // Feature 004: the built-in roles, and Org Owner for the demo admin. Loaded here, so `migrate` doesn't need it.
    const { seedAuthorization } = await import("./authz-cli.ts");
    if ((await seedAuthorization(db as never)) === "assigned")
      context.log(`Gave ${DEMO.email} the Org Owner role in "${DEMO.orgSlug}"`);
    // Feature 005: every installed module on in the demo App.
    const { seedModules } = await import("./directory-cli.ts");
    const enabled = await seedModules(db as never);
    if (enabled > 0) context.log(`Turned on ${enabled} installed module(s) in "${DEMO.appSlug}"`);
    const { upgradeTrust } = await import("../server/trust/upgrade.ts");
    const upgraded = await upgradeTrust(db, runtime, { log: (line) => context.log(`trust: ${line}`) });
    if (!upgraded.alreadyProtected) context.log("Protected the installation with its key");
    return EXIT_CODES.ok;
  } catch (error) {
    if (error instanceof SeedRefusedError) {
      context.error(error.message);
      return error.reason === "pending" ? EXIT_CODES.pending : EXIT_CODES.refused;
    }
    throw error;
  }
}

export async function runDbCommand(command: DbCommand, context: DbCliContext): Promise<number> {
  // Two connections: the migration lock holds one while Drizzle migrates on the other.
  const pool = new pg.Pool({ connectionString: command.databaseUrl, max: 2 });
  const db = drizzle(pool);
  try {
    if (command.command === "migrate") return await migrateCommand(db, command, context);
    if (command.command === "migrate-status") return await statusCommand(db, context);
    return await seedCommand(db, context);
  } catch (error) {
    context.error(error instanceof Error ? error.message : String(error));
    return exitCodeForError(error);
  } finally {
    await pool.end();
  }
}
