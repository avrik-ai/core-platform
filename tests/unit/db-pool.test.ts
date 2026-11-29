// @vitest-environment node
/** The recommended pool settings, and the idle-connection error listener (code review 2026-11-11, P1 #14). */

import { describe, expect, it } from "vitest";

import { corePlatformPoolOptions, unencryptedConnection, watchPool } from "../../src/db/pool.ts";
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

describe("unencryptedConnection", () => {
  it("names a database on another network that's reached with no TLS", () => {
    expect(unencryptedConnection("postgres://app:secret@db.example.com:5432/app")).toContain("db.example.com");
    expect(unencryptedConnection("postgres://app@10.0.3.7/app?sslmode=disable")).toContain("10.0.3.7");
    expect(unencryptedConnection("postgres://app@db.example.com/app?sslmode=prefer")).not.toBeNull();
    // The password in the address is never part of the warning.
    expect(unencryptedConnection("postgres://app:secret@db.example.com/app")).not.toContain("secret");
  });

  it("is quiet when the connection is encrypted, or stays on the host or a private network name", () => {
    for (const url of [
      "postgres://app@db.example.com/app?sslmode=verify-full",
      "postgres://app@db.example.com/app?sslmode=require",
      "postgres://app@db.example.com/app?ssl=true",
      "postgres://app@localhost:5432/app",
      "postgres://app@127.0.0.1/app",
      "postgres://app@[::1]/app",
      "postgres://app@postgres:5432/app",
      "postgres:///app?host=/var/run/postgresql",
      "not a url",
    ]) {
      expect(unencryptedConnection(url), url).toBeNull();
    }
  });
});
