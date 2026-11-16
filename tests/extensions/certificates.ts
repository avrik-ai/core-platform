/**
 * Extension certificates for tests (feature 012, task T003, research R2). It generates an Ed25519 key pair in memory,
 * signs certificates in the license-key format with it, and never writes the private key anywhere: signing keys never
 * enter this repository, test keys included (CLAUDE.md).
 *
 * Signing is synchronous because extensions are defined when a module is imported. `trustTestCertificates()` adds the
 * public key to CORE_PLATFORM_LICENSE_TEST_KEYS in this process, which core reads only outside production or with
 * CORE_PLATFORM_ALLOW_TEST_LICENSES=1, so a test-signed extension loads only in a test setup.
 */

import { generateKeyPairSync, randomUUID, sign } from "node:crypto";

export const EXTENSION_CERTIFICATE_TYPE = "avrik-extension+jwt";
export const TEST_KEYS_VARIABLE = "CORE_PLATFORM_LICENSE_TEST_KEYS";

export type CertificateClaims = {
  kind?: string;
  id: string;
  version?: string;
  features?: string[];
  namespaces?: string[];
  iat?: number;
};

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

export type CertificateSigner = {
  kid: string;
  publicJwk: { kty: "OKP"; crv: "Ed25519"; x: string; kid: string; use: "sig"; alg: "EdDSA" };
  sign(claims: CertificateClaims, options?: { header?: Record<string, unknown> }): string;
};

export function createCertificateSigner(options: { kid?: string } = {}): CertificateSigner {
  const kid = options.kid ?? `test-${randomUUID().slice(0, 8)}`;
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const x = String(publicKey.export({ format: "jwk" }).x);
  return {
    kid,
    publicJwk: { kty: "OKP", crv: "Ed25519", x, kid, use: "sig", alg: "EdDSA" },
    sign(claims, signOptions = {}) {
      const header = encode({ alg: "EdDSA", typ: EXTENSION_CERTIFICATE_TYPE, kid, ...signOptions.header });
      const payload = encode({
        kind: "extension",
        version: "1.0.0",
        features: [],
        namespaces: ["platform"],
        iat: Math.floor(Date.now() / 1000),
        ...claims,
      });
      const signature = sign(null, Buffer.from(`${header}.${payload}`), privateKey).toString("base64url");
      return `${header}.${payload}.${signature}`;
    },
  };
}

/** The process-wide test signer, created on first use. */
let shared: CertificateSigner | null = null;
export function testCertificateSigner(): CertificateSigner {
  shared ??= createCertificateSigner();
  return shared;
}

/** Adds a signer's public key to the test keys this process accepts, keeping any already there. */
export function trustTestCertificates(signer: CertificateSigner = testCertificateSigner()): void {
  const current = process.env[TEST_KEYS_VARIABLE];
  const keys: { kid: string }[] = current ? (JSON.parse(current) as { keys: { kid: string }[] }).keys : [];
  if (!keys.some((key) => key.kid === signer.kid)) keys.push(signer.publicJwk);
  process.env[TEST_KEYS_VARIABLE] = JSON.stringify({ keys });
}

/** A certificate for `id` from the shared test signer, trusted in this process. */
export function testCertificate(claims: CertificateClaims): string {
  const signer = testCertificateSigner();
  trustTestCertificates(signer);
  return signer.sign(claims);
}
