/**
 * A license signer for tests (feature 009, research R2 and R14). It generates an Ed25519 key pair in memory, signs
 * license keys with it, and never writes the private key anywhere: license signing keys never enter this repository,
 * test keys included (CLAUDE.md).
 */

import { CompactSign, exportJWK, generateKeyPair, importJWK, type JWK } from "jose";

import { generateKeyPairSync, randomUUID } from "node:crypto";

export type LicenseClaims = {
  iss: string;
  jti: string;
  sub: string;
  customer: string;
  scope: { org: string } | { installation: string };
  edition: string;
  modules: Record<string, { seats?: number; apps?: number }>;
  iat: number;
  nbf: number;
  exp: number;
  grace_days?: number;
  read_only_days?: number;
  [claim: string]: unknown;
};

export type PublicJwks = { keys: { kty: "OKP"; crv: "Ed25519"; x: string; kid: string; use: "sig"; alg: "EdDSA" }[] };

export type TestSigner = {
  kid: string;
  publicJwks: PublicJwks;
  /** The private JWK, for handing to Playwright workers through the environment. Never write it to disk. */
  privateJwk: JWK;
  sign(claims: LicenseClaims, options?: { header?: Record<string, unknown> }): Promise<string>;
};

const SECONDS = (date: Date) => Math.floor(date.getTime() / 1000);
const DAY = 86_400;

/** Valid claims per contracts/license-key.md, with overrides. Dates default to a year from now. */
export function claims(overrides: Partial<LicenseClaims> = {}): LicenseClaims {
  const now = SECONDS(new Date());
  return {
    iss: "avrik",
    jti: `lic_${randomUUID().slice(0, 8)}`,
    sub: "cus_test",
    customer: "Example Corp",
    scope: { org: randomUUID() },
    edition: "enterprise",
    modules: { reports: {} },
    iat: now - DAY,
    nbf: now - DAY,
    exp: now + 365 * DAY,
    ...overrides,
  };
}

async function signerFrom(privateJwk: JWK, kid: string): Promise<TestSigner> {
  const key = await importJWK({ ...privateJwk, alg: "EdDSA" }, "EdDSA");
  const { d: _private, kid: _kid, ...publicPart } = privateJwk;
  return {
    kid,
    privateJwk: { ...privateJwk, kid },
    publicJwks: { keys: [{ kty: "OKP", crv: "Ed25519", x: String(publicPart.x), kid, use: "sig", alg: "EdDSA" }] },
    async sign(payload, options = {}) {
      const header = { alg: "EdDSA", typ: "avrik-license+jwt", kid, ...options.header };
      return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
        .setProtectedHeader(header as { alg: string })
        .sign(key);
    },
  };
}

/** A fresh in-memory signer. Its kid starts with `test-`, as test keys must (research R2). */
export async function createTestSigner(options: { kid?: string } = {}): Promise<TestSigner> {
  const kid = options.kid ?? `test-${randomUUID().slice(0, 8)}`;
  const { privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  return signerFrom(await exportJWK(privateKey), kid);
}

/** A signer rebuilt from a private JWK passed through the environment (the console's end-to-end workers). */
export function signerFromJwk(privateJwk: JWK & { kid: string }): Promise<TestSigner> {
  return signerFrom(privateJwk, privateJwk.kid);
}

/** The token with one character of its payload changed, so its signature no longer verifies. */
export function tamper(token: string): string {
  const [header, payload, signature] = token.split(".") as [string, string, string];
  const json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
  json.customer = `${String(json.customer)}!`;
  return `${header}.${Buffer.from(JSON.stringify(json)).toString("base64url")}.${signature}`;
}

/** Claims with dates relative to `now`, in days: `ends` days from now (negative for the past). */
export function datedClaims(now: Date, endsInDays: number, overrides: Partial<LicenseClaims> = {}): LicenseClaims {
  const at = SECONDS(now);
  return claims({ iat: at - 400 * DAY, nbf: at - 400 * DAY, exp: at + Math.round(endsInDays * DAY), ...overrides });
}

/**
 * A key pair made synchronously, for Playwright's config, which can't wait for a promise. Kept in memory and passed to
 * the web server (the public half) and the workers (the private half) through the environment only.
 */
export function generateTestKeyPair(kid = `test-${randomUUID().slice(0, 8)}`): {
  kid: string;
  publicJwks: PublicJwks;
  privateJwk: JWK & { kid: string };
} {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" }) as JWK;
  return {
    kid,
    publicJwks: { keys: [{ kty: "OKP", crv: "Ed25519", x: String(jwk.x), kid, use: "sig", alg: "EdDSA" }] },
    privateJwk: { ...jwk, kid },
  };
}
