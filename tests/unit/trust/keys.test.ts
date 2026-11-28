import { describe, expect, it } from "vitest";

import {
  checkValue,
  currentKey,
  derive,
  developmentKeyring,
  environmentKeys,
  formatKey,
  generateInstallationKey,
  KEY_PURPOSES,
  KeyUnavailableError,
  parseKeyring,
  rootPublicValue,
} from "../../../src/server/trust/keys";
import { TEST_MASTER_KEY } from "../../fixtures/trust/test-key";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("installation keys", () => {
  it("round-trips a key through its text form", () => {
    const key = generateInstallationKey(3);
    const [parsed] = parseKeyring(formatKey(key), "test");
    expect(parsed?.version).toBe(3);
    expect(Buffer.from(parsed?.key ?? []).equals(Buffer.from(key.key))).toBe(true);
  });

  it("reads several versions from commas or lines, and the highest is current", () => {
    const one = formatKey(generateInstallationKey(1));
    const two = formatKey(generateInstallationKey(2));
    expect(currentKey(parseKeyring(`${two},${one}`, "env")).version).toBe(2);
    expect(parseKeyring(`# comment\n${one}\n${two}\n`, "file").map((key) => key.version)).toEqual([1, 2]);
  });

  it("refuses malformed, short and duplicate keys without repeating them", () => {
    const secretish = "cpk1.1.not-a-real-key-at-all";
    expect(() => parseKeyring(secretish, "CORE_PLATFORM_MASTER_KEY")).toThrow(KeyUnavailableError);
    try {
      parseKeyring(secretish, "CORE_PLATFORM_MASTER_KEY");
    } catch (error) {
      expect(String((error as Error).message)).not.toContain("not-a-real-key");
    }
    expect(() => parseKeyring(`${TEST_MASTER_KEY},${TEST_MASTER_KEY}`, "env")).toThrow(/two keys with version 1/);
    expect(() => parseKeyring("", "env")).toThrow(/holds no key/);
  });

  it("derives a different, stable key for every purpose", () => {
    const [key] = parseKeyring(TEST_MASTER_KEY, "test");
    if (!key) throw new Error("no key");
    const derived = KEY_PURPOSES.map((purpose) => derive(key, purpose).toString("hex"));
    expect(new Set(derived).size).toBe(KEY_PURPOSES.length);
    expect(derive(key, "seal").toString("hex")).toBe(derived[KEY_PURPOSES.indexOf("seal")]);
    expect(derive(key, "seal")).toHaveLength(32);
  });

  it("makes a stable, 16-byte check value and a root public value", () => {
    const [key] = parseKeyring(TEST_MASTER_KEY, "test");
    if (!key) throw new Error("no key");
    expect(Buffer.from(checkValue(key), "base64url")).toHaveLength(16);
    expect(checkValue(key)).toBe(checkValue(key));
    expect(rootPublicValue(key)).toMatch(/^cpp1\.1\.[A-Za-z0-9_-]{43}$/);
    expect(rootPublicValue(generateInstallationKey(1))).not.toBe(rootPublicValue(key));
  });

  // The key in core-platform's own compose files is public, so a real installation must never run on it.
  it("refuses the published development key in production, unless it's said to be a demonstration", async () => {
    const published = "cpk1.1.BzxxptsQRXqv5BlOg7jtIleMwfYrYJXK_zRpntMIPXI";
    await expect(environmentKeys({ CORE_PLATFORM_MASTER_KEY: published }).load()).resolves.toHaveLength(1);
    await expect(
      environmentKeys({ CORE_PLATFORM_MASTER_KEY: published, NODE_ENV: "production" }).load(),
    ).rejects.toThrow(/development key published/);
    // Also as an older version in a keyring, and from a file.
    const dir = mkdtempSync(join(tmpdir(), "cp-keys-"));
    writeFileSync(join(dir, "keys"), `${published}\n${TEST_MASTER_KEY.replace("cpk1.1.", "cpk1.2.")}\n`);
    await expect(
      environmentKeys({ CORE_PLATFORM_MASTER_KEY_FILE: join(dir, "keys"), NODE_ENV: "production" }).load(),
    ).rejects.toThrow(/development key published/);
    await expect(
      environmentKeys({
        CORE_PLATFORM_MASTER_KEY: published,
        NODE_ENV: "production",
        CORE_PLATFORM_ALLOW_DEVELOPMENT_SECRETS: "1",
      }).load(),
    ).resolves.toHaveLength(1);
    await expect(
      environmentKeys({ CORE_PLATFORM_MASTER_KEY: TEST_MASTER_KEY, NODE_ENV: "production" }).load(),
    ).resolves.toHaveLength(1);
  });

  it("reads the environment, then the file, and never generates a key in production", async () => {
    await expect(environmentKeys({ CORE_PLATFORM_MASTER_KEY: TEST_MASTER_KEY }).load()).resolves.toHaveLength(1);
    const dir = mkdtempSync(join(tmpdir(), "cp-keys-"));
    await expect(environmentKeys({ CORE_PLATFORM_MASTER_KEY_FILE: join(dir, "missing") }).load()).rejects.toThrow(
      /can't be read/,
    );
    await expect(environmentKeys({ NODE_ENV: "production" }).load()).rejects.toThrow(/No installation key/);
  });

  it("creates a development key file that only its owner can read", () => {
    const dir = mkdtempSync(join(tmpdir(), "cp-dev-key-"));
    const path = join(dir, ".core-platform", "master.key");
    const first = developmentKeyring(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(formatKey(currentKey(developmentKeyring(path)))).toBe(formatKey(currentKey(first)));
    expect(readFileSync(path, "utf8")).toMatch(/^cpk1\.1\./);
  });
});
