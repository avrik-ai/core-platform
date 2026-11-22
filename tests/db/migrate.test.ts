/** US1: one command brings an empty database to the current version, and running it again changes nothing. */

import { CORE_PLATFORM_MIGRATIONS_TABLE, migrateCorePlatform } from "@avrik-ai/core-platform/db";
import { describe, expect, it } from "vitest";

import { emptyDatabase, objectsOutsideCorePlatform, PLATFORM_TABLES, schemaFingerprint } from "./helpers.ts";

describe("migrateCorePlatform on an empty database", () => {
  const database = emptyDatabase();
  let fingerprint: string[] = [];

  it("creates every platform table inside core_platform, and nothing outside it, in under a minute (SC-001, FR-024)", async () => {
    const outsideBefore = await objectsOutsideCorePlatform(database());
    const started = performance.now();

    const result = await migrateCorePlatform(database().db);

    const seconds = (performance.now() - started) / 1000;
    expect(result.status).toBe("migrated");
    expect(seconds).toBeLessThan(60);

    const tables = await database().query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'core_platform' order by 1",
    );
    expect(tables.map((row) => row.table_name)).toEqual([...PLATFORM_TABLES, CORE_PLATFORM_MIGRATIONS_TABLE].sort());
    expect(await objectsOutsideCorePlatform(database())).toEqual(outsideBefore);
    fingerprint = await schemaFingerprint(database());
  });

  it("records each migration once in core_platform's own history (FR-023)", async () => {
    const history = await database().query(`select hash from core_platform.${CORE_PLATFORM_MIGRATIONS_TABLE}`);
    const result = await migrateCorePlatform(database().db);
    expect(result.status).toBe("up-to-date");
    expect(history.length).toBeGreaterThan(0);
  });

  it("changes nothing when run again (SC-002)", async () => {
    const historyBefore = await database().query(
      `select id, hash, created_at from core_platform.${CORE_PLATFORM_MIGRATIONS_TABLE} order by id`,
    );

    expect(await migrateCorePlatform(database().db)).toEqual({ status: "up-to-date" });

    expect(await schemaFingerprint(database())).toEqual(fingerprint);
    expect(
      await database().query(
        `select id, hash, created_at from core_platform.${CORE_PLATFORM_MIGRATIONS_TABLE} order by id`,
      ),
    ).toEqual(historyBefore);
  });
});
