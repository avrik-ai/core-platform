// @vitest-environment node
/** License public keys (feature 009 task T005, research R2). */

import { describe, expect, it } from "vitest";

import { acceptedKeys, avrikKeys, testKeysFromEnv } from "../../../src/server/license/keys.ts";
import { readFileSync } from "node:fs";

const testKey = { kty: "OKP", crv: "Ed25519", x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo", kid: "test-one" };
const json = (keys: object[]) => JSON.stringify({ keys });

describe("license keys", () => {
  it("carries the same Avrik keys as go/licensing/keys.json", () => {
    const go = JSON.parse(readFileSync(new URL("../../../go/licensing/keys.json", import.meta.url), "utf8")) as {
      keys: object[];
    };
    expect(avrikKeys()).toEqual(go.keys);
  });

  it("ignores test keys in production", () => {
    expect(testKeysFromEnv({ NODE_ENV: "production", CORE_PLATFORM_LICENSE_TEST_KEYS: json([testKey]) })).toEqual([]);
  });

  it("reads test keys in production only with CORE_PLATFORM_ALLOW_TEST_LICENSES=1", () => {
    const keys = testKeysFromEnv({
      NODE_ENV: "production",
      CORE_PLATFORM_ALLOW_TEST_LICENSES: "1",
      CORE_PLATFORM_LICENSE_TEST_KEYS: json([testKey]),
    });
    expect(keys.map((key) => key.kid)).toEqual(["test-one"]);
  });

  it("reads test keys outside production", () => {
    const env = { NODE_ENV: "test", CORE_PLATFORM_LICENSE_TEST_KEYS: json([testKey]) };
    expect(acceptedKeys(env).map((key) => key.kid)).toEqual([...avrikKeys().map((key) => key.kid), "test-one"]);
  });

  it("throws for a test key whose kid doesn't start with test-", () => {
    expect(() =>
      testKeysFromEnv({ NODE_ENV: "test", CORE_PLATFORM_LICENSE_TEST_KEYS: json([{ ...testKey, kid: "avrik-1" }]) }),
    ).toThrow(/must start with "test-"/);
  });

  it("throws for a private key", () => {
    expect(() =>
      testKeysFromEnv({ NODE_ENV: "test", CORE_PLATFORM_LICENSE_TEST_KEYS: json([{ ...testKey, d: "secret" }]) }),
    ).toThrow(/private key/);
  });

  it("names the variable for invalid JSON", () => {
    expect(() => testKeysFromEnv({ NODE_ENV: "test", CORE_PLATFORM_LICENSE_TEST_KEYS: "{nope" })).toThrow(
      /CORE_PLATFORM_LICENSE_TEST_KEYS/,
    );
  });
});
