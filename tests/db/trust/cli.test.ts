/** The `core-platform trust` commands (contracts in docs/security.md). */

import { describe, expect, it } from "vitest";

import { parseKeyring } from "../../../src/server/trust/keys.ts";
import { createTrustRuntime } from "../../../src/server/trust/runtime.ts";
import { parseTrustArgs, runTrustCommand } from "../../../src/tools/trust-cli.ts";
import { migratedDatabase, testTrust } from "../helpers.ts";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function capture() {
  const lines: string[] = [];
  const errors: string[] = [];
  return { lines, errors, log: (line: string) => lines.push(line), error: (line: string) => errors.push(line) };
}

describe("core-platform trust", () => {
  const database = migratedDatabase();

  it("parses its commands and refuses unknown ones", () => {
    expect(parseTrustArgs(["trust", "init"], {})).toEqual({ command: "init" });
    expect(parseTrustArgs(["trust", "status"], { DATABASE_URL: "postgres://x" })).toEqual({
      command: "status",
      databaseUrl: "postgres://x",
    });
    expect(parseTrustArgs(["trust", "status"], {})).toEqual({ error: "Set DATABASE_URL or pass --database-url" });
    expect(parseTrustArgs(["trust", "frobnicate"], {})).toMatchObject({
      error: expect.stringMatching(/Unknown command/),
    });
  });

  it("creates a key file only its owner can read, never replaces one, and shows the recovery copy", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cp-trust-init-"));
    const out = join(dir, "master.key");
    const first = capture();
    expect(await runTrustCommand({ command: "init", out }, first)).toBe(0);
    expect(statSync(out).mode & 0o777).toBe(0o600);
    const [key] = parseKeyring(readFileSync(out, "utf8"), out);
    expect(key?.version).toBe(1);
    expect(first.lines.join("\n")).toMatch(/Recovery copy/);
    expect(first.lines.join("\n")).toMatch(/cpp1\.1\./);
    writeFileSync(join(dir, "other.key"), "x");
    const second = capture();
    expect(await runTrustCommand({ command: "init", out: join(dir, "other.key") }, second)).toBe(6);
    expect(readFileSync(join(dir, "other.key"), "utf8")).toBe("x");
  });

  it("reports the installation's protection, and refuses a key that isn't its own", async () => {
    const context = { ...capture(), runtime: testTrust, db: database().db as never };
    expect(await runTrustCommand({ command: "status", databaseUrl: database().url }, context)).toBe(0);
    expect(context.lines.join("\n")).toMatch(/Protected: yes/);
    const publicKeys = { ...capture(), runtime: testTrust, db: database().db as never };
    expect(await runTrustCommand({ command: "public", databaseUrl: database().url }, publicKeys)).toBe(0);
    expect(publicKeys.lines[0]).toMatch(/^cpp1\.1\./);

    const other = createTrustRuntime({
      keys: { id: "other", load: async () => parseKeyring("cpk1.1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "x") },
    });
    const wrong = { ...capture(), runtime: other, db: database().db as never };
    expect(await runTrustCommand({ command: "status", databaseUrl: database().url }, wrong)).toBe(6);
    expect(wrong.errors.join("\n")).toMatch(/doesn't match this installation/);
  });
});
