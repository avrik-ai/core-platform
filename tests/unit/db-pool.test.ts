// @vitest-environment node
/** The recommended pool settings, and the idle-connection error listener (code review 2026-11-11, P1 #14). */

import { describe, expect, it } from "vitest";

import { corePlatformPoolOptions, watchPool } from "../../src/db/pool.ts";
import { EventEmitter } from "node:events";

describe("corePlatformPoolOptions", () => {
  it("sets timeouts, which can be overridden", () => {
    expect(corePlatformPoolOptions("postgres://x")).toEqual({
      connectionString: "postgres://x",
      max: 10,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
      statement_timeout: 60_000,
      idle_in_transaction_session_timeout: 60_000,
    });
    expect(corePlatformPoolOptions("postgres://x", { max: 1 }).max).toBe(1);
  });
});

describe("watchPool", () => {
  it("handles an idle connection's error, which would otherwise end the process", () => {
    const pool = new EventEmitter();
    const logged: string[] = [];
    expect(watchPool(pool, (message) => logged.push(message))).toBe(pool);
    // EventEmitter throws on "error" with no listener, as node-postgres's pool does.
    expect(() => pool.emit("error", new Error("terminating connection due to administrator command"))).not.toThrow();
    expect(logged[0]).toContain("terminating connection");
  });
});
