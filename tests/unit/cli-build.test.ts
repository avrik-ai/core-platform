/**
 * The published CLI is bundled with the "react-server" condition, so commands that use `./server` modules don't hit
 * the "server-only" marker's error (tasks T007).
 */
import { afterAll, describe, expect, it } from "vitest";

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
// tests/.tmp is gitignored, so a fresh checkout doesn't have it.
mkdirSync(join(root, "tests/.tmp"), { recursive: true });
const directory = mkdtempSync(join(root, "tests/.tmp/cli-build-"));
const outfile = join(directory, "cli.mjs");

afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("dist/cli.mjs", () => {
  it("bundles server modules without the server-only error", { timeout: 60_000 }, () => {
    execFileSync("node", ["scripts/build-cli.ts", "--outfile", outfile], {
      cwd: root,
      env: { ...process.env, NODE_NO_WARNINGS: "1" },
    });
    expect(readFileSync(outfile, "utf8")).not.toContain("cannot be imported from a Client Component");
    const result = spawnSync("node", [outfile], { encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Usage:");
    // An authentication command loads ./server modules through the bundle.
    const { DATABASE_URL: _unused, ...env } = process.env;
    const auth = spawnSync("node", [outfile, "auth", "token", "list", "--user", "a@example.com"], {
      encoding: "utf8",
      env,
    });
    expect(auth.stderr).not.toContain("Client Component");
    expect(auth.stderr).toContain("No database");
    expect(auth.status).toBe(2);
  });
});
