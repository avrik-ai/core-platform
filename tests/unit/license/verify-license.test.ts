// @vitest-environment node
/** verifyLicense for paid modules' own code (feature 009 task T062, contracts/server.md, research R12). */
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { forgetTrustedLicenseKeys, trustLicenseKeys } from "../../../src/server/license/keys.ts";
import { verifyLicense } from "../../../src/server/license/verify.ts";
import { claims, createTestSigner, type TestSigner } from "../../support/license-signer.ts";

const DAY = 86_400;
const NOW = new Date("2027-01-01T00:00:00.000Z");
const S = NOW.getTime() / 1000;
const ORG = "6f1c2d8e-4b7a-4c1e-9d0f-2a3b4c5d6e7f";
const INSTALLATION = "0b8e3f8a-5d4c-4a3b-8c2d-1e0f9a8b7c6d";

let signer: TestSigner;
beforeAll(async () => {
  signer = await createTestSigner();
});
const base = (overrides = {}) =>
  claims({ scope: { org: ORG }, iat: S - 400 * DAY, nbf: S - 400 * DAY, exp: S + 100 * DAY, ...overrides });

afterEach(() => {
  forgetTrustedLicenseKeys();
});

describe("verifyLicense", () => {
  it("accepts the keys the product trusts, and keys passed as publicKeys", async () => {
    const product = await createTestSigner({ kid: "reports-1" });
    const key = await product.sign(base());
    expect(await verifyLicense(key, { module: "reports", now: NOW })).toEqual({
      licensed: false,
      reason: "unknown-signer",
    });
    expect((await verifyLicense(key, { module: "reports", now: NOW, publicKeys: product.publicJwks })).licensed).toBe(
      true,
    );
    trustLicenseKeys(product.publicJwks, "licensing.publicKeys");
    expect((await verifyLicense(key, { module: "reports", now: NOW })).licensed).toBe(true);
  });

  it("never reads CORE_PLATFORM_LICENSE_TEST_KEYS, even outside production: test keys only through testKeys", async () => {
    const saved = process.env.CORE_PLATFORM_LICENSE_TEST_KEYS;
    process.env.CORE_PLATFORM_LICENSE_TEST_KEYS = JSON.stringify(signer.publicJwks);
    try {
      const key = await signer.sign(base());
      expect(await verifyLicense(key, { module: "reports", now: NOW })).toEqual({
        licensed: false,
        reason: "unknown-signer",
      });
      expect((await verifyLicense(key, { module: "reports", now: NOW, testKeys: signer.publicJwks })).licensed).toBe(
        true,
      );
    } finally {
      if (saved === undefined) delete process.env.CORE_PLATFORM_LICENSE_TEST_KEYS;
      else process.env.CORE_PLATFORM_LICENSE_TEST_KEYS = saved;
    }
  });

  it("reports each stage, and a locked key as ended", async () => {
    const at = async (exp: number) =>
      verifyLicense(await signer.sign(base({ exp })), { module: "reports", now: NOW, testKeys: signer.publicJwks });
    expect((await at(S + 100 * DAY)) as { stage: string }).toMatchObject({ licensed: true, stage: "active" });
    expect(await at(S + 10 * DAY)).toMatchObject({ licensed: true, stage: "expiring" });
    expect(await at(S - 5 * DAY)).toMatchObject({ licensed: true, stage: "grace" });
    expect(await at(S - 20 * DAY)).toMatchObject({ licensed: true, stage: "read-only" });
    expect(await at(S - 50 * DAY)).toEqual({ licensed: false, reason: "ended" });
  });

  it("checks the org and installation when given", async () => {
    const orgKey = await signer.sign(base());
    const installationKey = await signer.sign(base({ scope: { installation: INSTALLATION } }));
    const check = (key: string, options: { orgId?: string; installationId?: string }) =>
      verifyLicense(key, { module: "reports", now: NOW, testKeys: signer.publicJwks, ...options });
    expect((await check(orgKey, { orgId: ORG })).licensed).toBe(true);
    expect(await check(orgKey, { orgId: INSTALLATION })).toEqual({ licensed: false, reason: "wrong-scope" });
    expect((await check(installationKey, { installationId: INSTALLATION })).licensed).toBe(true);
    expect(await check(installationKey, { installationId: ORG })).toEqual({ licensed: false, reason: "wrong-scope" });
    // An org-scoped key isn't checked against an installation id, and the other way round.
    expect((await check(orgKey, { installationId: INSTALLATION })).licensed).toBe(true);
  });
});
