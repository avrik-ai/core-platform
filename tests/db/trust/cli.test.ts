/** The `core-platform trust` commands (contracts in docs/security.md). */

import { describe, expect, it } from "vitest";

import { KeyServiceError } from "../../../src/server/trust/key-services/common.ts";
import { fakeKeyService } from "../../../src/server/trust/key-services/fake.ts";
import { environmentKeys, formatKey, parseKeyring } from "../../../src/server/trust/keys.ts";
import { createTrustRuntime } from "../../../src/server/trust/runtime.ts";
import { parseTrustArgs, runTrustCommand } from "../../../src/tools/trust-cli.ts";
import { migratedDatabase, testTrust } from "../helpers.ts";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
    expect(
      parseTrustArgs(["trust", "init", "--key-service", "aws-kms", "--key", "alias/cp", "--version", "2"], {}),
    ).toEqual({ command: "init", version: 2, keyService: { provider: "aws-kms", keyRef: "alias/cp" } });
    expect(parseTrustArgs(["trust", "wrap", "--key-service", "vault-transit", "--key", "transit/cp"], {})).toEqual({
      command: "wrap",
      keyService: { provider: "vault-transit", keyRef: "transit/cp" },
    });
    expect(parseTrustArgs(["trust", "wrap"], {})).toEqual({
      error: "trust wrap needs --key-service <service> and --key <key>",
    });
    expect(parseTrustArgs(["trust", "init", "--key-service", "aws-kms"], {})).toEqual({
      error: "--key-service and --key go together",
    });
    expect(parseTrustArgs(["trust", "init", "--key-service", "my-hsm", "--key", "k"], {})).toMatchObject({
      error: expect.stringMatching(/must be one of aws-kms, gcp-kms, azure-key-vault, vault-transit/),
    });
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

  it("creates a key already wrapped by a key service, printing only the wrapped value and the recovery copy", async () => {
    const service = fakeKeyService("gcp-kms");
    const context = { ...capture(), keyServices: async () => service };
    const keyRef = "projects/p/locations/global/keyRings/r/cryptoKeys/k";
    expect(
      await runTrustCommand({ command: "init", version: 3, keyService: { provider: "gcp-kms", keyRef } }, context),
    ).toBe(0);
    const setting = context.lines.find((line) => line.startsWith("CORE_PLATFORM_MASTER_KEY="));
    expect(setting).toMatch(/^CORE_PLATFORM_MASTER_KEY=cpw1\.gcp-kms\.3\./);
    const recovery =
      context.lines[
        context.lines.indexOf("Recovery copy, shown once. Store it apart from the database and its backups:") + 1
      ];
    expect(recovery?.trim()).toMatch(/^cpk1\.3\./);
    const keyring = await environmentKeys(
      { CORE_PLATFORM_MASTER_KEY: setting?.slice("CORE_PLATFORM_MASTER_KEY=".length) },
      { resolve: async () => service },
    ).load();
    expect(formatKey(keyring[0] as never)).toBe(recovery?.trim());
  });

  it("refuses, in one line, when the key service can't be used or there's no key to wrap", async () => {
    const broken = {
      ...capture(),
      keyServices: async () => Promise.reject(new KeyServiceError("VAULT_ADDR isn't set", false)),
    };
    const target = { provider: "vault-transit", keyRef: "transit/k" };
    expect(await runTrustCommand({ command: "init", keyService: target }, broken)).toBe(6);
    expect(broken.errors.join("\n")).toMatch(/vault-transit key transit\/k can't be used: VAULT_ADDR isn't set/);
    expect(broken.lines.join("\n")).not.toMatch(/cpk1\./);

    const previous = { key: process.env.CORE_PLATFORM_MASTER_KEY, file: process.env.CORE_PLATFORM_MASTER_KEY_FILE };
    delete process.env.CORE_PLATFORM_MASTER_KEY;
    delete process.env.CORE_PLATFORM_MASTER_KEY_FILE;
    try {
      const nothing = { ...capture(), keyServices: async () => fakeKeyService("vault-transit") };
      expect(await runTrustCommand({ command: "wrap", keyService: target }, nothing)).toBe(6);
      expect(nothing.errors.join("\n")).toMatch(/No installation key/);
      const out = join(mkdtempSync(join(tmpdir(), "cp-unwrap-")), "plain.key");
      const none = capture();
      expect(await runTrustCommand({ command: "unwrap", out }, none)).toBe(6);
      expect(none.errors.join("\n")).toMatch(/No installation key/);
      expect(existsSync(out)).toBe(false);
    } finally {
      if (previous.key !== undefined) process.env.CORE_PLATFORM_MASTER_KEY = previous.key;
      if (previous.file !== undefined) process.env.CORE_PLATFORM_MASTER_KEY_FILE = previous.file;
    }
  });

  it("registers nothing when a backend's secrets can't be wrapped", async () => {
    const service = fakeKeyService("aws-kms");
    service.failNext(10, false);
    const context = { ...capture(), runtime: testTrust, db: database().db as never, keyServices: async () => service };
    const add = {
      command: "backend" as const,
      action: "add" as const,
      databaseUrl: database().url,
      name: "unwrappable",
      by: "cli test",
      keyService: { provider: "aws-kms", keyRef: "alias/missing" },
    };
    expect(await runTrustCommand(add, context)).toBe(6);
    expect(context.errors.join("\n")).toMatch(/access denied/);
    expect(
      await database().query("select id from core_platform.backend_identities where name = 'unwrappable'"),
    ).toEqual([]);
    // The name is still free: with a key service that works, it registers.
    const working = {
      ...capture(),
      runtime: testTrust,
      db: database().db as never,
      keyServices: async () => fakeKeyService("aws-kms"),
    };
    expect(await runTrustCommand(add, working), working.errors.join()).toBe(0);
  });

  it("won't wrap, with the database, a key that isn't this installation's, and writes nothing", async () => {
    const other = createTrustRuntime({
      keys: { id: "other", load: async () => parseKeyring("cpk1.1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "x") },
    });
    const out = join(mkdtempSync(join(tmpdir(), "cp-wrap-")), "wrapped.key");
    const context = {
      ...capture(),
      runtime: other,
      db: database().db as never,
      keyServices: async () => fakeKeyService("aws-kms"),
    };
    const command = {
      command: "wrap" as const,
      out,
      databaseUrl: database().url,
      keyService: { provider: "aws-kms", keyRef: "alias/k" },
    };
    expect(await runTrustCommand(command, context)).toBe(6);
    expect(context.errors.join("\n")).toMatch(/doesn't match this installation/);
    expect(existsSync(out)).toBe(false);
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
