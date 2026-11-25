/**
 * The record of what an instance has seen, shared by processes using the same folder: a counter another process saw
 * is merged in, and an operator's accept-restore, from another process, replaces what a running console holds.
 */
import { describe, expect, it } from "vitest";

import { SeenFile } from "../../../src/server/trust/seen.ts";
import { testTrust } from "../helpers.ts";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("seen.json across processes", () => {
  it("merges what others saw, and takes an operator's replacement", async () => {
    const keys = await testTrust.keys();
    const folder = mkdtempSync(join(tmpdir(), "seen-"));
    const touch = (at: number) => utimesSync(join(folder, "seen.json"), at, at);
    try {
      const running = new SeenFile(folder);
      const other = new SeenFile(folder);
      running.record(keys, "db", "org:a", 5);
      running.flush();
      expect(other.get(keys, "db", "org:a")).toBe(5);

      // The operator accepts a restore from another process: the running console reads it.
      other.replace(keys, "db", { "org:a": 2 });
      touch(Date.now() / 1000 + 5);
      expect(running.get(keys, "db", "org:a")).toBe(2);

      // The console's next write keeps the operator's value and adds its own.
      running.record(keys, "db", "org:b", 7);
      running.flush();
      touch(Date.now() / 1000 + 10);
      expect(other.get(keys, "db", "org:a")).toBe(2);
      expect(other.get(keys, "db", "org:b")).toBe(7);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
