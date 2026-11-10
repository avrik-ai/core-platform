// @vitest-environment node
/** The API key and personal token format (research R13). */
import { describe, expect, it } from "vitest";

import { generateKey, hashesMatch, hashKey, parseKey } from "../../src/server/auth/credentials.ts";

describe("credentials", () => {
  it("are acp_<8>_<32>, with the prefix and a SHA-256 of the whole key stored", () => {
    const { key, prefix, hash } = generateKey();
    expect(key).toMatch(/^acp_[a-z0-9]{8}_[A-Za-z0-9]{32}$/);
    expect(prefix).toBe(key.slice(0, 12));
    expect(hash).toBe(hashKey(key));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(prefix);
    expect(parseKey(key)).toEqual({ prefix });
  });

  it("are different every time", () => {
    const keys = new Set(Array.from({ length: 200 }, () => generateKey().key));
    expect(keys.size).toBe(200);
  });

  it.each([
    "",
    "acp_",
    "acp_abcdefgh",
    "acp_ABCDEFGH_abcdefghijklmnopqrstuvwxyzABCDEF",
    "acp_abcdefgh_short",
    "xyz_abcdefgh_abcdefghijklmnopqrstuvwxyzABCDEF",
    "acp_abcdefgh_abcdefghijklmnopqrstuvwxyzABCDEF ",
    "acp_abcdefgh_abcdefghijklmnopqrstuvwxyzABCDE!",
  ])("rejects the malformed key %j", (value) => {
    expect(parseKey(value)).toBeNull();
  });

  it("compares hashes in constant time, and only equal ones match", () => {
    const hash = hashKey("acp_abcdefgh_abcdefghijklmnopqrstuvwxyzABCDEF");
    expect(hashesMatch(hash, hash)).toBe(true);
    expect(hashesMatch(hash, hashKey("acp_abcdefgh_abcdefghijklmnopqrstuvwxyzABCDEG"))).toBe(false);
    expect(hashesMatch(hash, hash.slice(1))).toBe(false);
  });
});
