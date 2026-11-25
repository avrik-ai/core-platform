/**
 * `./server` modules import "server-only", which throws outside React Server Components. Tests and the CLI run on the
 * server, so they resolve it to its empty build (tasks T007).
 */
import { describe, expect, it } from "vitest";

describe("./server outside Next.js", () => {
  it("loads in tests", { timeout: 30_000 }, async () => {
    await expect(import("../../src/server/index.ts")).resolves.toBeDefined();
  });
});
