// @vitest-environment node
/** License public keys: the product's and its extensions', and test keys (docs/licensing.md, section 4). */

import { afterEach, describe, expect, it } from "vitest";

import {
  acceptedKeys,
  forgetTrustedLicenseKeys,
  testKeysFromEnv,
  trustedKeys,
  trustKeysFromEnv,
  trustLicenseKeys,
} from "../../../src/server/license/keys.ts";

const testKey = { kty: "OKP", crv: "Ed25519", x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo", kid: "test-one" };
const json = (keys: object[]) => JSON.stringify({ keys });

const productKey = { kty: "OKP", crv: "Ed25519", x: "K_VMDHpGrnagM8Lg4i5wnuKUDGX1FHTZPWPB8yJSw1k", kid: "notes-1" };

afterEach(() => {
  forgetTrustedLicenseKeys();
});

describe("license keys", () => {
  it("carries no keys of its own", () => {
    expect(acceptedKeys({ NODE_ENV: "production" })).toEqual([]);
  });

  it("trusts the keys a product passes, and a repeat of the same key", () => {
    trustLicenseKeys({ keys: [productKey] }, "licensing.publicKeys");
    trustLicenseKeys({ keys: [productKey] }, "licensing.publicKeys");
    expect(acceptedKeys({ NODE_ENV: "production" }).map((key) => key.kid)).toEqual(["notes-1"]);
  });

  it("refuses a different key under a trusted id, a test id and a private key", () => {
    trustLicenseKeys({ keys: [productKey] }, "licensing.publicKeys");
    const other = { ...productKey, x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo" };
    expect(() => trustLicenseKeys({ keys: [other] }, "licensing.publicKeys")).toThrow(/already trusted/);
    expect(() => trustLicenseKeys({ keys: [{ ...productKey, kid: "test-x" }] }, "licensing.publicKeys")).toThrow(
      /is a test key id/,
    );
    expect(() => trustLicenseKeys({ keys: [{ ...productKey, kid: "n-2", d: "s" }] }, "licensing.publicKeys")).toThrow(
      /private key/,
    );
    expect(() => trustLicenseKeys({ nope: [] }, "licensing.publicKeys")).toThrow(/must be a JWK set/);
    expect(trustedKeys().map((key) => key.kid)).toEqual(["notes-1"]);
  });

  it("reads the CLI's keys from CORE_PLATFORM_LICENSE_PUBLIC_KEYS", () => {
    expect(trustKeysFromEnv({})).toBe(0);
    expect(trustKeysFromEnv({ CORE_PLATFORM_LICENSE_PUBLIC_KEYS: json([productKey]) })).toBe(1);
    expect(trustedKeys().map((key) => key.kid)).toEqual(["notes-1"]);
    expect(() => trustKeysFromEnv({ CORE_PLATFORM_LICENSE_PUBLIC_KEYS: "{nope" })).toThrow(
      /CORE_PLATFORM_LICENSE_PUBLIC_KEYS isn't valid JSON/,
    );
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
    trustLicenseKeys({ keys: [productKey] }, "licensing.publicKeys");
    expect(acceptedKeys(env).map((key) => key.kid)).toEqual(["notes-1", "test-one"]);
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
