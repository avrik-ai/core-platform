import { describe, expect, inject, it } from "vitest";

import { emptyDatabase, migratedDatabase } from "./helpers.ts";

describe("database test harness", () => {
  const database = emptyDatabase();

  it("gives each test file its own empty database on a supported Postgres", async () => {
    const [row] = await database().query<{ version: string; name: string }>(
      "select current_setting('server_version_num') as version, current_database() as name",
    );
    console.log(`Postgres ${row?.version} (${inject("postgresImage")})`);
    expect(Number(row?.version)).toBeGreaterThanOrEqual(160000);
    expect(row?.name).toBe(database().name);
  });
});

describe("migrated test databases", () => {
  const database = migratedDatabase();

  it("start at the current platform version", async () => {
    const rows = await database().query("select count(*)::int as count from core_platform.__core_platform_migrations");
    expect(rows[0]?.count).toBeGreaterThan(0);
  });
});
