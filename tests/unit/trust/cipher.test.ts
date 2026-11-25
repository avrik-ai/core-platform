import { describe, expect, it } from "vitest";

import { decryptPolicy, encryptPolicy, isEncrypted, type PolicyBinding } from "../../../src/server/trust/cipher";
import { parseKeyring } from "../../../src/server/trust/keys";
import { KeyCache } from "../../../src/server/trust/seal";
import { TEST_MASTER_KEY } from "../../fixtures/trust/test-key";

const keys = new KeyCache(parseKeyring(TEST_MASTER_KEY, "test"));
const binding: PolicyBinding = {
  id: "019a0000-0000-7000-8000-000000000501",
  orgId: "019a0000-0000-7000-8000-000000000001",
  kind: "static",
  permissionSetVersionId: "019a0000-0000-7000-8000-000000000601",
  ruleIndex: 0,
  systemKey: null,
};
const TEXT = 'permit (principal, action == Action::"demo:project:read", resource);';

describe("policy encryption", () => {
  it("round-trips, and the stored form holds no policy text", () => {
    const stored = encryptPolicy(keys, binding, TEXT);
    expect(isEncrypted(stored)).toBe(true);
    expect(stored).not.toContain("permit");
    expect(decryptPolicy(keys, binding, stored)).toBe(TEXT);
  });

  it("doesn't decrypt for another record, org, rule or kind, or after any change", () => {
    const stored = encryptPolicy(keys, binding, TEXT);
    for (const other of [
      { ...binding, id: "019a0000-0000-7000-8000-000000000502" },
      { ...binding, orgId: "019a0000-0000-7000-8000-000000000002" },
      { ...binding, ruleIndex: 1 },
      { ...binding, kind: "template" },
      { ...binding, permissionSetVersionId: null },
    ]) {
      expect(decryptPolicy(keys, other, stored)).toBeNull();
    }
    const last = stored.at(-2) === "A" ? "B" : "A";
    expect(decryptPolicy(keys, binding, `${stored.slice(0, -2)}${last}${stored.at(-1)}`)).toBeNull();
    expect(decryptPolicy(keys, binding, "not encrypted")).toBeNull();
  });

  it("never reuses a nonce", () => {
    const nonces = new Set<string>();
    for (let i = 0; i < 10_000; i++) nonces.add(encryptPolicy(keys, binding, TEXT).split(".")[2] as string);
    expect(nonces.size).toBe(10_000);
  });
});
