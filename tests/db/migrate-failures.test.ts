/** US1: failed, concurrent and out-of-date migration runs (FR-025, FR-026, FR-028, SC-006). */

import {
  CORE_PLATFORM_MIGRATIONS_TABLE,
  CorePlatformMigrationError,
  migrateCorePlatform,
} from "@avrik-ai/core-platform/db";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { describe, expect, it } from "vitest";

import { createDatabase, dropDatabase, objectsOutsideCorePlatform, schemaFingerprint } from "./helpers.ts";

const FAILING = new URL("./fixtures/migrations/failing", import.meta.url).pathname;
const LOCKING_FIRST = new URL("./fixtures/migrations/locking-first", import.meta.url).pathname;
const LOCKING = new URL("./fixtures/migrations/locking", import.meta.url).pathname;

async function withDatabase(action: (database: Awaited<ReturnType<typeof createDatabase>>) => Promise<void>) {
  const database = await createDatabase();
  try {
    await action(database);
  } finally {
    await dropDatabase(database);
  }
}

async function migrationError(promise: Promise<unknown>): Promise<CorePlatformMigrationError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CorePlatformMigrationError) return error;
    throw error;
  }
  throw new Error("Expected the migration run to fail");
}

describe("a failed migration", () => {
  it("names the migration that failed and rolls back the whole run (FR-025)", async () => {
    await withDatabase(async (database) => {
      const error = await migrationError(migrateCorePlatform(database.db, { migrationsFolder: FAILING }));

      expect(error.code).toBe("MIGRATION_FAILED");
      expect(error.migration).toBe("0001_fails");
      expect(error.message).toContain("0001_fails");
      // Neither migration's table exists, and no migration is recorded as applied.
      const tables = await database.query(
        "select table_name from information_schema.tables where table_name like 'fixture_%'",
      );
      expect(tables).toEqual([]);
      expect(await database.query(`select * from core_platform.${CORE_PLATFORM_MIGRATIONS_TABLE}`)).toEqual([]);
    });
  });
});

describe("a migration that needs a table another session is using", () => {
  it("gives up after the DDL lock timeout, rather than holding up that table's queries, and changes nothing", async () => {
    await withDatabase(async (database) => {
      await migrateCorePlatform(database.db, { migrationsFolder: LOCKING_FIRST });
      const reader = await database.pool.connect();
      try {
        // A long transaction that read the table: the ALTER waits for it, and every later query would wait behind.
        await reader.query("begin; select * from core_platform.fixture_busy");
        const started = Date.now();
        const error = await migrationError(
          migrateCorePlatform(database.db, { migrationsFolder: LOCKING, ddlLockTimeoutMs: 300 }),
        );
        expect(Date.now() - started).toBeLessThan(5_000);
        expect(error.code).toBe("MIGRATION_FAILED");
        expect(error.message).toMatch(/lock timeout/);
        expect(error.migration).toBe("0001_alters_it");
      } finally {
        await reader.query("rollback");
        reader.release();
      }
      const columns = await database.query(
        "select column_name from information_schema.columns where table_name = 'fixture_busy' order by 1",
      );
      expect(columns).toEqual([{ column_name: "id" }]);
      // Once the table is free, the same run goes through.
      expect(await migrateCorePlatform(database.db, { migrationsFolder: LOCKING })).toMatchObject({
        status: "migrated",
      });
    });
  });
});

describe("concurrent runs", () => {
  it("apply each migration exactly once (FR-026, SC-006)", async () => {
    await withDatabase(async (database) => {
      const pools = Array.from({ length: 4 }, () => new pg.Pool({ connectionString: database.url, max: 2 }));
      try {
        const results = await Promise.all(pools.map((pool) => migrateCorePlatform(drizzle(pool))));
        expect(results.filter((result) => result.status === "migrated")).toHaveLength(1);
        expect(results.filter((result) => result.status === "up-to-date")).toHaveLength(3);
      } finally {
        await Promise.all(pools.map((pool) => pool.end()));
      }
      const history = await database.query<{ hash: string; count: string }>(
        `select hash, count(*) from core_platform.${CORE_PLATFORM_MIGRATIONS_TABLE} group by hash`,
      );
      expect(history.every((row) => row.count === "1")).toBe(true);
    });
  });

  it("waits for another run's lock, then gives up with LOCK_TIMEOUT and changes nothing", async () => {
    await withDatabase(async (database) => {
      const holder = await database.pool.connect();
      try {
        await holder.query("select pg_advisory_lock(hashtext('core_platform.migrate'))");
        const outsideBefore = await objectsOutsideCorePlatform(database);

        const error = await migrationError(migrateCorePlatform(database.db, { lockTimeoutMs: 500 }));

        expect(error.code).toBe("LOCK_TIMEOUT");
        expect(await objectsOutsideCorePlatform(database)).toEqual(outsideBefore);
        const schemas = await database.query("select 1 from pg_namespace where nspname = 'core_platform'");
        expect(schemas).toEqual([]);
      } finally {
        await holder.query("select pg_advisory_unlock_all()");
        holder.release();
      }
    });
  });
});

describe("a database migrated by a newer version", () => {
  it("is reported with DATABASE_NEWER, and nothing is changed (FR-028)", async () => {
    await withDatabase(async (database) => {
      await migrateCorePlatform(database.db);
      await database.query(
        `insert into core_platform.${CORE_PLATFORM_MIGRATIONS_TABLE} (hash, created_at) values ('from-a-newer-version', 9999999999999)`,
      );
      const before = await schemaFingerprint(database);

      const error = await migrationError(migrateCorePlatform(database.db));

      expect(error.code).toBe("DATABASE_NEWER");
      expect(await schemaFingerprint(database)).toEqual(before);
    });
  });
});
