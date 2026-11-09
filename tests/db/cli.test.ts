/** US1: the compiled CLI, as products run it (contracts/cli.md). */
import { beforeAll, describe, expect, it } from "vitest";

import { emptyDatabase } from "./helpers.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const cli = resolve(root, "dist/cli.mjs");

function run(...args: string[]) {
  const result = spawnSync("node", [cli, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, DATABASE_URL: "" },
  });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

describe("core-platform migrate (dist/cli.mjs)", () => {
  const database = emptyDatabase();

  beforeAll(() => {
    execFileSync("node", ["scripts/build-cli.ts"], { cwd: root, env: { ...process.env, NODE_NO_WARNINGS: "1" } });
  });

  it("reports pending migrations on an empty database, with exit code 5", () => {
    const status = run("migrate", "status", "--database-url", database().url);
    expect(status.code).toBe(5);
    expect(status.out).toMatch(/Pending: 0000_initial/);
  });

  it("applies the migrations, then reports that core_platform is up to date", () => {
    const first = run("migrate", "--database-url", database().url);
    expect(first.code).toBe(0);
    expect(first.out).toMatch(/^Applied \d+ migrations: 0000_initial/);

    const second = run("migrate", "--database-url", database().url);
    expect(second.code).toBe(0);
    expect(second.out).toMatch(/core_platform is up to date \(\d{4}_[\w-]+\)/);

    expect(run("migrate", "status", "--database-url", database().url).code).toBe(0);
  });

  it("exits 3 and changes nothing when the database is newer", async () => {
    await database().query(
      "insert into core_platform.__core_platform_migrations (hash, created_at) values ('newer', 9999999999999)",
    );
    const result = run("migrate", "--database-url", database().url);
    expect(result.code).toBe(3);
    expect(result.out).toMatch(/newer version.*Nothing was changed/);
    expect(run("migrate", "status", "--database-url", database().url).code).toBe(3);
  });

  it("exits 2 with usage when there is no database to connect to", () => {
    const result = run("migrate");
    expect(result.code).toBe(2);
    expect(result.out).toMatch(/DATABASE_URL/);
  });
});
