import { describe, expect, it } from "vitest";

import { canonicalJson } from "../../../src/server/trust/canonical";
import { generateInstallationKey, parseKeyring } from "../../../src/server/trust/keys";
import { sealedTableNamed } from "../../../src/server/trust/registry";
import {
  addDigest,
  checkSeal,
  checkStatement,
  digestElement,
  KeyCache,
  sealInput,
  sealRow,
  signStatement,
  subtractDigest,
  ZERO_DIGEST,
} from "../../../src/server/trust/seal";
import { TEST_MASTER_KEY } from "../../fixtures/trust/test-key";

const keys = new KeyCache(parseKeyring(TEST_MASTER_KEY, "test"));
const assignments = sealedTableNamed("role_assignments");
if (!assignments) throw new Error("role_assignments isn't sealed");

const assignment = {
  id: "019a0000-0000-7000-8000-000000000101",
  orgId: "019a0000-0000-7000-8000-000000000001",
  roleId: "019a0000-0000-7000-8000-000000000201",
  principalType: "user",
  userId: "019a0000-0000-7000-8000-000000000301",
  teamId: null,
  serviceAccountId: null,
  appId: null,
  createdAt: new Date("2026-11-24T10:00:00.123Z"),
};

describe("seals", () => {
  it("verifies the row it was made for", () => {
    const seal = sealRow(keys, assignments, assignment);
    expect(seal).toMatch(/^s1\.1\.[A-Za-z0-9_-]{43}$/);
    expect(checkSeal(keys, assignments, { ...assignment, seal })).toBe("ok");
  });

  it("fails for any changed field, another row id, or a seal copied from another row", () => {
    const seal = sealRow(keys, assignments, assignment);
    expect(checkSeal(keys, assignments, { ...assignment, userId: "019a0000-0000-7000-8000-000000000302", seal })).toBe(
      "mismatch",
    );
    expect(checkSeal(keys, assignments, { ...assignment, id: "019a0000-0000-7000-8000-000000000102", seal })).toBe(
      "mismatch",
    );
    expect(checkSeal(keys, assignments, { ...assignment, appId: "019a0000-0000-7000-8000-000000000401", seal })).toBe(
      "mismatch",
    );
    const other = { ...assignment, id: "019a0000-0000-7000-8000-000000000103" };
    expect(checkSeal(keys, assignments, { ...assignment, seal: sealRow(keys, assignments, other) })).toBe("mismatch");
  });

  it("tells a missing, malformed or foreign-key seal apart", () => {
    expect(checkSeal(keys, assignments, { ...assignment, seal: null })).toBe("missing");
    expect(checkSeal(keys, assignments, { ...assignment, seal: "nonsense" })).toBe("malformed");
    const other = new KeyCache([generateInstallationKey(7)]);
    expect(checkSeal(keys, assignments, { ...assignment, seal: sealRow(other, assignments, assignment) })).toBe(
      "unknown-key",
    );
    const sameVersion = new KeyCache([generateInstallationKey(1)]);
    expect(checkSeal(keys, assignments, { ...assignment, seal: sealRow(sameVersion, assignments, assignment) })).toBe(
      "mismatch",
    );
  });

  it("encodes NULL, empty and field boundaries distinctly", () => {
    expect(sealInput(assignments, { ...assignment, appId: null })).not.toBe(
      sealInput(assignments, { ...assignment, appId: "" }),
    );
    expect(canonicalJson(["ab", "c"])).not.toBe(canonicalJson(["a", "bc"]));
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  it("reads a timestamp the same from a Date and from to_jsonb text", () => {
    const fromJson = { ...assignment, createdAt: "2026-11-24T10:00:00.123456+00:00" };
    expect(sealInput(assignments, fromJson)).toBe(sealInput(assignments, assignment));
  });

  it("refuses to seal a row that's missing a sealed field", () => {
    const { roleId: _dropped, ...partial } = assignment;
    expect(() => sealRow(keys, assignments, partial)).toThrow(/role_id wasn't read/);
  });
});

describe("digests and statements", () => {
  it("adds and removes elements in any order", () => {
    const a = digestElement(keys, 1, "roles", ["a"], "s1.1.x");
    const b = digestElement(keys, 1, "roles", ["b"], "s1.1.y");
    const ab = addDigest(addDigest(ZERO_DIGEST, a), b);
    expect(addDigest(addDigest(ZERO_DIGEST, b), a)).toBe(ab);
    expect(subtractDigest(ab, b)).toBe(addDigest(ZERO_DIGEST, a));
    expect(subtractDigest(subtractDigest(ab, a), b)).toBe(ZERO_DIGEST);
  });

  it("signs a key's counter and digest, and nothing else verifies", () => {
    const digest = addDigest(ZERO_DIGEST, digestElement(keys, 1, "roles", ["a"], "s1.1.x"));
    const statement = signStatement(keys, 1, "org:x", 4, digest);
    expect(checkStatement(keys, statement, "org:x", 4, digest)).toBe("ok");
    expect(checkStatement(keys, statement, "org:x", 3, digest)).toBe("mismatch");
    expect(checkStatement(keys, statement, "org:y", 4, digest)).toBe("mismatch");
    expect(checkStatement(keys, statement, "org:x", 4, ZERO_DIGEST)).toBe("mismatch");
    expect(checkStatement(keys, null, "org:x", 4, digest)).toBe("missing");
  });
});
