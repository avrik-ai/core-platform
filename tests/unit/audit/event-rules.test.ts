// @vitest-environment node
/**
 * The details rules for module events (feature 011, research R5, FR-013, SC-006). The shared fixtures hold Go and
 * Python to the same results; these pin the TypeScript side case by case.
 */
import { describe, expect, it } from "vitest";

import { checkDetails, looksLikeCredential, sensitiveName } from "../../../src/server/audit/event-rules.ts";

const problem = (details: unknown) => checkDetails(details).problem;
const jwt = (header: object) =>
  `${Buffer.from(JSON.stringify(header)).toString("base64url")}.${Buffer.from('{"sub":"u"}').toString("base64url")}.c2ln`;
const KEY = `acp_abcd1234_${"A".repeat(32)}`;

/** An object whose canonical form is exactly `bytes` long: {"a":"xxx…"} is 8 bytes plus the string. */
const sized = (bytes: number) => ({ a: "x".repeat(bytes - 8) });

describe("module event details", () => {
  it("accepts omitted details as {}, and returns them key-sorted", () => {
    expect(checkDetails(undefined)).toEqual({ problem: null, details: {}, canonical: "{}" });
    const result = checkDetails({ b: 1, a: { d: true, c: null } });
    expect(result.canonical).toBe('{"a":{"c":null,"d":true},"b":1}');
    // Integer-like keys sort as strings, by code point, unlike a JavaScript object's own order.
    expect(checkDetails({ 10: 1, 9: 2, b: 3 }).canonical).toBe('{"10":1,"9":2,"b":3}');
    expect(checkDetails({ "😀": 1, "｡": 2 }).canonical).toBe('{"｡":2,"😀":1}');
    expect(checkDetails({ s: 'a"b\\c\n\u0001\u2028é' }).canonical).toBe('{"s":"a\\"b\\\\c\\n\\u0001\u2028é"}');
  });

  it("refuses anything but an object of JSON values", () => {
    for (const value of [null, [], "text", 3, new Date()]) expect(problem(value)).toBe("details must be an object");
    expect(problem({ at: new Date() })).toBe("details must hold only JSON values");
    expect(problem({ n: Number.NaN })).toBe("details must hold only JSON values");
    expect(problem({ n: Number.POSITIVE_INFINITY })).toBe("details must hold only JSON values");
    expect(problem({ n: undefined })).toBe("details must hold only JSON values");
  });

  it("measures the canonical form in UTF-8 bytes, up to 16,384", () => {
    expect(JSON.stringify(sized(16_384)).length).toBe(16_384);
    expect(problem(sized(16_384))).toBeNull();
    expect(problem(sized(16_385))).toBe("details are larger than 16384 bytes");
    // "é" is two bytes in UTF-8, so 8,189 of them plus the 8 around them is 16,386 bytes.
    expect(problem({ a: "é".repeat(8_188) })).toBeNull();
    expect(problem({ a: "é".repeat(8_189) })).toBe("details are larger than 16384 bytes");
  });

  it("allows 5 levels, counting arrays, and refuses 6", () => {
    expect(problem({ a: { b: { c: { d: [1] } } } })).toBeNull();
    expect(problem({ a: { b: { c: { d: { e: [1] } } } } })).toBe("details are nested more than 5 levels");
    expect(problem({ a: [[[[[1]]]]] })).toBe("details are nested more than 5 levels");
  });

  it("refuses field names that are empty or longer than 100 characters, naming the path", () => {
    expect(problem({ ["x".repeat(100)]: 1 })).toBeNull();
    expect(problem({ q: { ["x".repeat(101)]: 1 } })).toBe(
      `details.q.${"x".repeat(101)}: names must be 1 to 100 characters`,
    );
    expect(problem({ "": 1 })).toBe("details.: names must be 1 to 100 characters");
  });

  it("refuses names that look like secrets, and keeps ids and counts", () => {
    for (const name of ["password", "apiKey", "api_key", "clientSecret", "tokenHash", "credentials", "keys"]) {
      expect(problem({ query: { [name]: "v" } })).toBe(`details.query.${name}: the name looks like a secret`);
    }
    for (const name of ["keyId", "tokenId", "keys_count", "monkey", "rows"]) expect(sensitiveName(name)).toBe(false);
  });

  it("refuses values that hold a credential, anywhere", () => {
    expect(problem({ note: KEY })).toBe("details.note: the value looks like a credential");
    expect(problem({ list: ["ok", `Bearer ${KEY}.`] })).toBe("details.list[1]: the value looks like a credential");
    expect(problem({ v: `acb_abcd1234_${"b".repeat(32)}` })).toBe("details.v: the value looks like a credential");
    expect(problem({ v: `scim_abcd1234_${"9".repeat(32)}` })).toBe("details.v: the value looks like a credential");
    expect(problem({ v: `Authorization: Bearer ${jwt({ alg: "EdDSA", kid: "k" })}` })).toBe(
      "details.v: the value looks like a credential",
    );
    expect(problem({ v: "-----BEGIN PRIVATE KEY-----\nMC4…" })).toBe("details.v: the value looks like a credential");
    expect(problem({ v: "-----BEGIN RSA PRIVATE KEY-----" })).toBe("details.v: the value looks like a credential");
  });

  it("lets look-alikes through", () => {
    for (const value of [
      `acp_abcd1234_${"A".repeat(31)}`,
      `xacp_abcd1234_${"A".repeat(32)}`,
      `acp_ABCD1234_${"A".repeat(32)}`,
      "www.example.com",
      "report.final.v2",
      jwt({ typ: "JWT" }),
      "-----BEGIN PUBLIC KEY-----",
    ]) {
      expect(looksLikeCredential(value)).toBe(false);
    }
  });

  it("reports the first problem in sorted key order", () => {
    expect(problem({ zeta: KEY, alpha: { password: "x" } })).toBe(
      "details.alpha.password: the name looks like a secret",
    );
  });
});
