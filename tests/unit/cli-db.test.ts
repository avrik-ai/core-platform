// @vitest-environment node

import { describe, expect, it } from "vitest";

import { CorePlatformMigrationError } from "../../src/db/migrate.ts";
import { EXIT_CODES, exitCodeForError, parseDbArgs, seedCommand } from "../../src/tools/db-cli.ts";

describe("parseDbArgs", () => {
  it("reads the connection string from DATABASE_URL", () => {
    expect(parseDbArgs(["migrate"], { DATABASE_URL: "postgres://env" })).toEqual({
      command: "migrate",
      databaseUrl: "postgres://env",
      lockTimeoutMs: 60_000,
      ddlLockTimeoutMs: 10_000,
    });
  });

  it("prefers --database-url over DATABASE_URL", () => {
    const parsed = parseDbArgs(["migrate", "--database-url", "postgres://flag"], { DATABASE_URL: "postgres://env" });
    expect(parsed).toMatchObject({ databaseUrl: "postgres://flag" });
  });

  it("recognizes migrate status and seed", () => {
    expect(parseDbArgs(["migrate", "status"], { DATABASE_URL: "x" })).toMatchObject({ command: "migrate-status" });
    expect(parseDbArgs(["seed"], { DATABASE_URL: "x" })).toMatchObject({ command: "seed" });
  });

  it("converts --lock-timeout and --ddl-lock-timeout from seconds", () => {
    expect(parseDbArgs(["migrate", "--lock-timeout", "5"], { DATABASE_URL: "x" })).toMatchObject({
      lockTimeoutMs: 5000,
    });
    expect(parseDbArgs(["migrate", "--ddl-lock-timeout", "0"], { DATABASE_URL: "x" })).toMatchObject({
      ddlLockTimeoutMs: 0,
    });
  });

  it.each([
    [["migrate"], {}, /DATABASE_URL/],
    [["migrate", "--database-url"], {}, /--database-url/],
    [["migrate", "--lock-timeout", "soon"], { DATABASE_URL: "x" }, /--lock-timeout/],
    [["migrate", "--ddl-lock-timeout", "-1"], { DATABASE_URL: "x" }, /--ddl-lock-timeout/],
    [["migrate", "sideways"], { DATABASE_URL: "x" }, /sideways/],
    [["migrate", "--force"], { DATABASE_URL: "x" }, /--force/],
  ])("rejects %j", (args, env, message) => {
    const parsed = parseDbArgs(args, env);
    expect(parsed).toHaveProperty("error");
    expect("error" in parsed && parsed.error).toMatch(message);
  });
});

describe("exitCodeForError", () => {
  it("maps each migration error to its documented exit code (contracts/cli.md)", () => {
    expect(exitCodeForError(new CorePlatformMigrationError("DATABASE_NEWER", "newer"))).toBe(EXIT_CODES.databaseNewer);
    expect(exitCodeForError(new CorePlatformMigrationError("LOCK_TIMEOUT", "lock"))).toBe(EXIT_CODES.lockTimeout);
    expect(exitCodeForError(new CorePlatformMigrationError("MIGRATION_FAILED", "failed"))).toBe(EXIT_CODES.failed);
    expect(exitCodeForError(new Error("connection refused"))).toBe(EXIT_CODES.failed);
  });

  it("uses the documented numbers", () => {
    expect(EXIT_CODES).toEqual({
      ok: 0,
      failed: 1,
      usage: 2,
      databaseNewer: 3,
      lockTimeout: 4,
      pending: 5,
      refused: 6,
      // Feature 003's commands: the same for another org's record as for a missing one.
      notFound: 7,
    });
  });
});

describe("seedCommand", () => {
  const run = async (env: Record<string, string>) => {
    const messages: string[] = [];
    // Both refusals happen before any query, so no database is needed.
    const code = await seedCommand({} as never, {
      migrationsFolder: "unused",
      env,
      log: (message) => messages.push(message),
      error: (message) => messages.push(message),
    });
    return { code, messages };
  };

  it("exits 6 without CORE_PLATFORM_ALLOW_SEED=true", async () => {
    expect(await run({})).toEqual({
      code: EXIT_CODES.refused,
      messages: ["Seeding is for development only. Set CORE_PLATFORM_ALLOW_SEED=true to run it."],
    });
  });

  it("exits 6 in production, even when allowed", async () => {
    expect(await run({ CORE_PLATFORM_ALLOW_SEED: "true", NODE_ENV: "production" })).toEqual({
      code: EXIT_CODES.refused,
      messages: ["Seeding never runs in production."],
    });
  });
});
