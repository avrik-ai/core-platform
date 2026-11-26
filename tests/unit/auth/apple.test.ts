// @vitest-environment node
/**
 * Apple's client secret: an ES256 JWT signed with the .p8 key, naming the Team ID, Key ID and Services ID, lasting less
 * than Apple's six-month maximum, renewed with a week left; and the refusals for settings that can't work.
 */
import { describe, expect, it } from "vitest";

import { APPLE_ORIGIN, APPLE_SECRET_LIFETIME_S, appleKey, appleSecretSource } from "../../../src/server/auth/apple.ts";
import { SignInConfigError } from "../../../src/server/auth/sign-in-methods.ts";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";

// Made for this test only, in memory: nothing here is a key Apple issued.
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const options = { clientId: "com.example.console", teamId: "ABCDE12345", keyId: "KEY1234567", privateKey: pem };

function decode(jwt: string) {
  const [header, claims, signature] = jwt.split(".") as [string, string, string];
  return {
    header: JSON.parse(Buffer.from(header, "base64url").toString()),
    claims: JSON.parse(Buffer.from(claims, "base64url").toString()),
    valid: verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      { key: createPublicKey(privateKey), dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    ),
  };
}

describe("Apple's client secret", () => {
  it("is signed with the key and names the team, key and Services ID", () => {
    const now = 1_800_000_000;
    const { header, claims, valid } = decode(appleSecretSource(options, () => now)());
    expect(valid).toBe(true);
    expect(header).toEqual({ alg: "ES256", kid: "KEY1234567" });
    expect(claims).toEqual({
      iss: "ABCDE12345",
      iat: now,
      exp: now + APPLE_SECRET_LIFETIME_S,
      aud: APPLE_ORIGIN,
      sub: "com.example.console",
    });
    expect(APPLE_SECRET_LIFETIME_S).toBeLessThan(180 * 24 * 3600);
  });

  it("stays the same until a week is left, then is renewed", () => {
    let now = 1_800_000_000;
    const secret = appleSecretSource(options, () => now);
    const first = secret();
    now += APPLE_SECRET_LIFETIME_S - 8 * 24 * 3600;
    expect(secret()).toBe(first);
    now += 2 * 24 * 3600;
    const renewed = secret();
    expect(renewed).not.toBe(first);
    expect(decode(renewed).claims.iat).toBe(now);
  });

  it("takes a key pasted into one line, with its line breaks written as \\n", () => {
    expect(() => appleKey({ ...options, privateKey: pem.replaceAll("\n", "\\n") })).not.toThrow();
  });

  it("refuses settings that can't work, in one line", () => {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs8" });
    for (const [bad, message] of [
      [{ teamId: "short" }, /teamId/],
      [{ keyId: "" }, /keyId/],
      [{ privateKey: "not a key" }, /isn't a \.p8 key/],
      [{ privateKey: rsa.toString() }, /isn't a P-256 key/],
      [{ privateKey: undefined, privateKeyFile: "/nonexistent/AuthKey.p8" }, /can't be read/],
      [{ privateKey: undefined }, /needs its \.p8 private key/],
    ] as const) {
      expect(() => appleKey({ ...options, ...bad })).toThrow(SignInConfigError);
      expect(() => appleKey({ ...options, ...bad })).toThrow(message);
    }
  });
});
