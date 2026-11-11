// @vitest-environment node
/** License key verification (feature 009 task T004, contracts/license-key.md). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { verifyKey, verifyLicense } from "../../../src/server/license/verify.ts";
import { claims, createTestSigner, type TestSigner, tamper } from "../../support/license-signer.ts";

const DAY = 86_400;
const NOW = new Date("2027-01-01T00:00:00.000Z");
const S = NOW.getTime() / 1000;
const ORG = "6f1c2d8e-4b7a-4c1e-9d0f-2a3b4c5d6e7f";
const INSTALLATION = "0b8e3f8a-5d4c-4a3b-8c2d-1e0f9a8b7c6d";

let signer: TestSigner;
let other: TestSigner;
let originalFetch: typeof fetch;

const base = (overrides = {}) =>
  claims({ scope: { org: ORG }, iat: S - DAY, nbf: S - DAY, exp: S + 100 * DAY, ...overrides });
const check = (token: string, scope: { org?: string; installation?: string } = { org: ORG }, now = NOW) =>
  verifyKey(token, { keys: signer.publicJwks.keys, scope, now });
const reason = async (token: string, scope?: { org?: string; installation?: string }, now?: Date) => {
  const result = await check(token, scope, now);
  return result.ok ? "ok" : result.reason;
};
function unsigned(header: object, payload: object) {
  const enc = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${enc(header)}.${enc(payload)}.${Buffer.from("x".repeat(64)).toString("base64url")}`;
}

beforeAll(async () => {
  signer = await createTestSigner();
  other = await createTestSigner();
  originalFetch = globalThis.fetch;
  // Offline (FR-001): any network call fails the suite.
  globalThis.fetch = (() => {
    throw new Error("verification must not use the network");
  }) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = originalFetch;
});

describe("malformed", () => {
  it("refuses a token that isn't a JWS", async () => {
    expect(await reason("not a token")).toBe("malformed");
    expect(await reason("a.b")).toBe("malformed");
  });
  it("refuses alg none and HS256", async () => {
    const kid = signer.kid;
    expect(await reason(unsigned({ alg: "none", typ: "avrik-license+jwt", kid }, base()))).toBe("malformed");
    expect(await reason(unsigned({ alg: "HS256", typ: "avrik-license+jwt", kid }, base()))).toBe("malformed");
  });
  it("refuses a missing or wrong typ", async () => {
    expect(await reason(await signer.sign(base(), { header: { typ: undefined } }))).toBe("malformed");
    expect(await reason(await signer.sign(base(), { header: { typ: "JWT" } }))).toBe("malformed");
  });
  for (const name of ["crit", "jku", "jwk", "x5u", "x5c"]) {
    it(`refuses a ${name} header`, async () => {
      const value = name === "crit" ? ["exp"] : name === "jwk" ? { kty: "OKP" } : name === "x5c" ? ["x"] : "https://x";
      const header = { alg: "EdDSA", typ: "avrik-license+jwt", kid: signer.kid, [name]: value };
      expect(await reason(unsigned(header, base()))).toBe("malformed");
    });
  }
  const bad: [string, object][] = [
    ["a missing claim", { sub: undefined }],
    ["an empty customer", { customer: "" }],
    ["a customer over 200 characters", { customer: "x".repeat(201) }],
    ["an empty jti", { jti: "" }],
    ["a jti over 100 characters", { jti: "x".repeat(101) }],
    ["another edition", { edition: "free" }],
    ["no modules", { modules: {} }],
    ["a limit of 0", { modules: { reports: { seats: 0 } } }],
    ["a fractional limit", { modules: { reports: { apps: 1.5 } } }],
    ["exp not after nbf", { exp: S - DAY }],
    ["grace_days over 365", { grace_days: 366 }],
    ["read_only_days below 0", { read_only_days: -1 }],
    ["a scope with both", { scope: { org: ORG, installation: INSTALLATION } }],
    ["another issuer", { iss: "someone" }],
  ];
  for (const [name, overrides] of bad) {
    it(`refuses ${name}`, async () => {
      const payload = { ...base(), ...overrides } as Record<string, unknown>;
      for (const key of Object.keys(payload)) if (payload[key] === undefined) delete payload[key];
      expect(await reason(await signer.sign(payload as never))).toBe("malformed");
    });
  }
  it("accepts 0 and 365 day lengths", async () => {
    expect(await reason(await signer.sign(base({ grace_days: 0, read_only_days: 365 })))).toBe("ok");
  });
});

describe("the other reasons, in order", () => {
  it("unknown-signer", async () => {
    expect(await reason(await other.sign(base()))).toBe("unknown-signer");
  });
  it("invalid-signature", async () => {
    expect(await reason(tamper(await signer.sign(base())))).toBe("invalid-signature");
  });
  it("wrong-scope", async () => {
    expect(await reason(await signer.sign(base()), { org: INSTALLATION })).toBe("wrong-scope");
    const installationKey = await signer.sign(base({ scope: { installation: INSTALLATION } }));
    expect(await reason(installationKey, { installation: ORG })).toBe("wrong-scope");
    expect(await reason(installationKey, { installation: INSTALLATION })).toBe("ok");
  });
  it("not-yet-valid", async () => {
    expect(await reason(await signer.sign(base({ nbf: S + DAY, exp: S + 10 * DAY })))).toBe("not-yet-valid");
  });
  it("ended, only after the read-only period", async () => {
    const token = await signer.sign(base({ nbf: S - 100 * DAY, exp: S - 10 * DAY }));
    expect(await reason(token)).toBe("ok");
    const past = await signer.sign(base({ nbf: S - 100 * DAY, exp: S - 44 * DAY }));
    expect(await reason(past)).toBe("ended");
    const result = await check(past);
    expect(result.ok === false && result.license?.licenseId).toBeTruthy();
  });
  it("reports invalid-signature for a key that's both tampered and ended", async () => {
    const token = tamper(await signer.sign(base({ nbf: S - 100 * DAY, exp: S - 60 * DAY })));
    expect(await reason(token)).toBe("invalid-signature");
  });
  it("tolerates a start up to 5 minutes ahead", async () => {
    expect(await reason(await signer.sign(base({ nbf: S + 4 * 60 })))).toBe("ok");
    expect(await reason(await signer.sign(base({ nbf: S + 6 * 60 })))).toBe("not-yet-valid");
  });
  it("verifies keys signed by either of two keys in the set (rotation)", async () => {
    const keys = [...signer.publicJwks.keys, ...other.publicJwks.keys];
    for (const by of [signer, other]) {
      const result = await verifyKey(await by.sign(base()), { keys, scope: { org: ORG }, now: NOW });
      expect(result.ok).toBe(true);
    }
  });
});

describe("verifyLicense", () => {
  it("returns module-not-covered for a module the key doesn't list", async () => {
    const token = await signer.sign(base());
    expect(await verifyLicense(token, { module: "compliance", now: NOW, testKeys: signer.publicJwks })).toEqual({
      licensed: false,
      reason: "module-not-covered",
    });
  });
  it("returns the LicenseCheck fields for a valid key", async () => {
    const token = await signer.sign(
      base({ jti: "lic_1", customer: "Acme", edition: "pro", modules: { reports: { seats: 5, apps: 2 } } }),
    );
    expect(
      await verifyLicense(token, { module: "reports", orgId: ORG, now: NOW, testKeys: signer.publicJwks }),
    ).toEqual({
      licensed: true,
      stage: "active",
      endsAt: new Date((S + 100 * DAY) * 1000),
      nextStageAt: new Date((S + 70 * DAY) * 1000),
      limits: { seats: 5, apps: 2 },
      edition: "pro",
      licenseId: "lic_1",
      customer: "Acme",
    });
  });
  it("ignores unknown claims", async () => {
    const token = await signer.sign({ ...base(), future_claim: { anything: true } });
    expect((await verifyLicense(token, { module: "reports", now: NOW, testKeys: signer.publicJwks })).licensed).toBe(
      true,
    );
  });
});
