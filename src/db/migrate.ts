/**
 * Runs the platform's migrations (contracts/db-exports.md, research R5). It wraps Drizzle's migrator and adds what
 * Drizzle doesn't do: a lock, so concurrent runs apply each migration once (FR-026), and a version check, so an older
 * version never runs against a newer database (FR-028). Drizzle applies a whole run in one transaction (FR-025).
 *
 * Never call it on application startup (FR-027). Inside a bundled app, pass `migrationsFolder` (research R7).
 */
import { DrizzleQueryError } from "drizzle-orm/errors";
import { drizzle, type NodePgClient, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

import { CORE_PLATFORM_MIGRATIONS_TABLE, CORE_PLATFORM_SCHEMA } from "./schema/constants";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** A Drizzle database created with node-postgres, for example `drizzle(pool)`. */
export type CorePlatformDatabase = NodePgDatabase<Record<string, unknown>> & { $client: NodePgClient };

export type MigrateCorePlatformOptions = {
  /** Defaults to the migrations folder shipped beside this module. Pass it when the code is bundled. */
  migrationsFolder?: string;
  /** How long to wait for another run's lock. Default 60 seconds. */
  lockTimeoutMs?: number;
  /**
   * How long a migration statement waits for a table lock, such as one held by a long query, before the run fails and
   * nothing changes. Default 10 seconds; 0 waits as long as it takes. A statement waiting for a lock holds up every
   * query on that table behind it, so a short wait keeps an upgrade from stalling the console (code review
   * 2026-11-11, P1 #13). Run it again when the database is quieter, or raise this.
   */
  ddlLockTimeoutMs?: number;
};

export type MigrateCorePlatformResult = { status: "up-to-date" } | { status: "migrated"; applied: string[] };

export type MigrationErrorCode = "DATABASE_NEWER" | "LOCK_TIMEOUT" | "MIGRATION_FAILED";

export class CorePlatformMigrationError extends Error {
  readonly code: MigrationErrorCode;
  /** The migration that failed, for MIGRATION_FAILED. */
  readonly migration?: string;

  constructor(code: MigrationErrorCode, message: string, options: { migration?: string; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = "CorePlatformMigrationError";
    this.code = code;
    if (options.migration !== undefined) this.migration = options.migration;
  }
}

export type MigrationStatus = {
  applied: string[];
  pending: string[];
  /** Set when the database has migrations this version doesn't know. */
  newer?: { count: number };
};

type JournalEntry = { tag: string; when: number };

/** One key per database. Product migrations don't use it. */
const LOCK_KEY = "hashtext('core_platform.migrate')";
const LOCK_POLL_MS = 200;

export const DEFAULT_MIGRATIONS_FOLDER = fileURLToPath(new URL("./migrations", import.meta.url));

function readJournal(folder: string): JournalEntry[] {
  const path = join(folder, "meta", "_journal.json");
  if (!existsSync(path)) throw new Error(`No migrations found: ${path} doesn't exist`);
  const journal = JSON.parse(readFileSync(path, "utf8")) as { entries: JournalEntry[] };
  return journal.entries;
}

/**
 * The parts of a node-postgres client this module uses. Declared here rather than imported from "pg", so products
 * that use ./db without pg installed still type-check (pg is an optional peer).
 */
type Queryable = {
  query<Row>(text: string, values?: unknown[]): Promise<{ rows: Row[] }>;
};
type Released = Queryable & { release(destroy?: boolean | Error): void };
type PoolLike = Queryable & {
  totalCount: number;
  options: { max?: number };
  connect(): Promise<Queryable & { release(): void }>;
};

async function appliedTimestamps(client: Queryable): Promise<number[]> {
  const table = `${CORE_PLATFORM_SCHEMA}.${CORE_PLATFORM_MIGRATIONS_TABLE}`;
  const exists = await client.query<{ exists: boolean }>("select to_regclass($1) is not null as exists", [table]);
  if (!exists.rows[0]?.exists) return [];
  const rows = await client.query<{ created_at: string }>(`select created_at from ${table} order by created_at`);
  return rows.rows.map((row) => Number(row.created_at));
}

function compare(journal: JournalEntry[], applied: number[]): MigrationStatus {
  const known = new Set(journal.map((entry) => entry.when));
  const unknown = applied.filter((when) => !known.has(when));
  // Drizzle applies every migration newer than the latest one recorded.
  const latest = applied.length > 0 ? Math.max(...applied) : Number.NEGATIVE_INFINITY;
  const status: MigrationStatus = {
    applied: journal.filter((entry) => entry.when <= latest).map((entry) => entry.tag),
    pending: journal.filter((entry) => entry.when > latest).map((entry) => entry.tag),
  };
  if (unknown.length > 0) status.newer = { count: unknown.length };
  return status;
}

function newerError(status: MigrationStatus): CorePlatformMigrationError {
  const latest = status.applied.at(-1) ?? "none";
  return new CorePlatformMigrationError(
    "DATABASE_NEWER",
    `core_platform was migrated by a newer version (${status.newer?.count} migration(s) this version doesn't know; ` +
      `its latest is ${latest}). Nothing was changed.`,
  );
}

async function withClient<T>(db: CorePlatformDatabase, action: (client: Queryable) => Promise<T>) {
  const client = db.$client as unknown as PoolLike | Queryable;
  if ("totalCount" in client) {
    // The lock holds one connection while Drizzle migrates on another.
    if (client.options.max === 1) {
      throw new Error("migrateCorePlatform needs a pool with at least 2 connections, or a single pg.Client");
    }
    const connection = await client.connect();
    try {
      return await action(connection);
    } finally {
      connection.release();
    }
  }
  return action(client);
}

/**
 * Runs Drizzle's migrator on one connection with `lock_timeout` set: a second connection from a pool, or the single
 * client the lock already uses. The setting is reset afterwards, since the connection goes back to its owner.
 */
async function withMigrationClient<T>(
  db: CorePlatformDatabase,
  lockClient: Queryable,
  timeoutMs: number,
  action: (db: CorePlatformDatabase) => Promise<T>,
): Promise<T> {
  const pool = db.$client as unknown as PoolLike | Queryable;
  const owned: Released | null = "totalCount" in pool ? await pool.connect() : null;
  const connection: Queryable = owned ?? lockClient;
  let broken = false;
  try {
    await connection.query(`set lock_timeout = ${Math.max(0, Math.floor(timeoutMs))}`);
    return await action(drizzle(connection as unknown as NodePgClient) as unknown as CorePlatformDatabase);
  } finally {
    await connection.query("reset lock_timeout").catch(() => {
      broken = true;
    });
    // A connection that can't even reset is discarded rather than handed back to the pool.
    owned?.release(broken);
  }
}

async function acquireLock(client: Queryable, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await client.query<{ locked: boolean }>(`select pg_try_advisory_lock(${LOCK_KEY}) as locked`);
    if (result.rows[0]?.locked) return;
    if (Date.now() >= deadline) {
      throw new CorePlatformMigrationError(
        "LOCK_TIMEOUT",
        "Another migration run is still in progress. Nothing was changed.",
      );
    }
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
}

/** Finds the migration that contains the statement Postgres rejected. */
function failedMigration(folder: string, journal: JournalEntry[], error: unknown): string | undefined {
  if (!(error instanceof DrizzleQueryError)) return undefined;
  const statement = error.query.trim();
  return journal.find((entry) => readFileSync(join(folder, `${entry.tag}.sql`), "utf8").includes(statement))?.tag;
}

/** Reports applied and pending migrations without changing anything. */
export async function corePlatformMigrationStatus(
  db: CorePlatformDatabase,
  options: Pick<MigrateCorePlatformOptions, "migrationsFolder"> = {},
): Promise<MigrationStatus> {
  const journal = readJournal(options.migrationsFolder ?? DEFAULT_MIGRATIONS_FOLDER);
  return withClient(db, async (client) => compare(journal, await appliedTimestamps(client)));
}

/** Applies pending platform migrations. Never call it on application startup (FR-027). */
export async function migrateCorePlatform(
  db: CorePlatformDatabase,
  options: MigrateCorePlatformOptions = {},
): Promise<MigrateCorePlatformResult> {
  const folder = options.migrationsFolder ?? DEFAULT_MIGRATIONS_FOLDER;
  const journal = readJournal(folder);

  return withClient(db, async (lockClient) => {
    await acquireLock(lockClient, options.lockTimeoutMs ?? 60_000);
    try {
      const status = compare(journal, await appliedTimestamps(lockClient));
      if (status.newer) throw newerError(status);
      if (status.pending.length === 0) return { status: "up-to-date" };

      try {
        await withMigrationClient(db, lockClient, options.ddlLockTimeoutMs ?? 10_000, (migrationDb) =>
          migrate(migrationDb, {
            migrationsFolder: folder,
            migrationsSchema: CORE_PLATFORM_SCHEMA,
            migrationsTable: CORE_PLATFORM_MIGRATIONS_TABLE,
          }),
        );
      } catch (error) {
        const migration = failedMigration(folder, journal, error);
        const reason = error instanceof DrizzleQueryError && error.cause ? error.cause.message : String(error);
        throw new CorePlatformMigrationError(
          "MIGRATION_FAILED",
          `Migration ${migration ?? "(unknown)"} failed: ${reason}. Nothing was changed.`,
          { cause: error, ...(migration ? { migration } : {}) },
        );
      }
      return { status: "migrated", applied: status.pending };
    } finally {
      await lockClient.query(`select pg_advisory_unlock(${LOCK_KEY})`);
    }
  });
}
