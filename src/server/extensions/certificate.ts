/**
 * Extension certificates (feature 012, research R2): what admits an extension to a console. A certificate is a compact
 * JWS signed with Ed25519, in the license key format, by a key from the same set that signs license keys
 * (`../license/keys.ts`). core-platform checks the signature and the claims, never a package name, so it doesn't name
 * or look for any particular extension (FR-002, FR-006a).
 *
 * Verification is synchronous, with node:crypto, because extensions are checked when `console.ts` is imported. It's a
 * policy gate, not a security boundary: anyone can fork core-platform and remove it.
 */
import "server-only";

import { z } from "zod";

import { acceptedKeys, type LicensePublicKey, TEST_KID_PREFIX } from "../license/keys";
import { createPublicKey, verify } from "node:crypto";

export const EXTENSION_CERTIFICATE_TYPE = "avrik-extension+jwt";
export const EXTENSION_NAMESPACES = ["platform"] as const;
export type ExtensionNamespace = (typeof EXTENSION_NAMESPACES)[number];

const claimsSchema = z.object({
  kind: z.literal("extension"),
  id: z.string().min(1).max(64),
  version: z.string().min(1).max(64),
  features: z.array(z.string().regex(/^[a-z][a-z0-9-]{1,62}$/)).max(1),
  namespaces: z.array(z.enum(EXTENSION_NAMESPACES)).max(EXTENSION_NAMESPACES.length),
  iat: z.number().int().nonnegative(),
});

export type ExtensionCertificate = {
  id: string;
  version: string;
  /** The licensed feature, such as "enterprise", or none. */
  feature: string | null;
  namespaces: ExtensionNamespace[];
  issuedAt: Date;
  kid: string;
  /** Signed with a `test-` key, accepted only in a test setup. */
  test: boolean;
};

export type CertificateCheck =
  | { ok: true; certificate: ExtensionCertificate }
  | { ok: false; reason: "malformed" | "unknown-signer" | "test-key" | "invalid-signature" };

function decode(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

/** Checks a certificate's shape and signature against `keys`, Avrik's plus test keys where allowed by default. */
export function checkCertificate(text: string, keys: LicensePublicKey[] = acceptedKeys()): CertificateCheck {
  const parts = text.trim().split(".");
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
    return { ok: false, reason: "malformed" };
  }
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = decode(headerPart) as Record<string, unknown> | null;
  if (
    header?.alg !== "EdDSA" ||
    header.typ !== EXTENSION_CERTIFICATE_TYPE ||
    typeof header.kid !== "string" ||
    !header.kid ||
    ["crit", "jku", "jwk", "x5u", "x5c"].some((name) => name in header)
  ) {
    return { ok: false, reason: "malformed" };
  }
  const claims = claimsSchema.safeParse(decode(payloadPart));
  if (!claims.success) return { ok: false, reason: "malformed" };
  const kid = header.kid;
  const jwk = keys.find((key) => key.kid === kid);
  if (!jwk) return { ok: false, reason: kid.startsWith(TEST_KID_PREFIX) ? "test-key" : "unknown-signer" };
  let valid = false;
  try {
    const key = createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, format: "jwk" });
    valid = verify(null, Buffer.from(`${headerPart}.${payloadPart}`), key, Buffer.from(signaturePart, "base64url"));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "invalid-signature" };
  return {
    ok: true,
    certificate: {
      id: claims.data.id,
      version: claims.data.version,
      feature: claims.data.features[0] ?? null,
      namespaces: claims.data.namespaces,
      issuedAt: new Date(claims.data.iat * 1000),
      kid,
      test: kid.startsWith(TEST_KID_PREFIX),
    },
  };
}

/** The refusal message for a failed check, as contracts/extensions.md lists them. */
export function certificateProblem(reason: Exclude<CertificateCheck, { ok: true }>["reason"]): string {
  switch (reason) {
    case "malformed":
      return "certificate isn't a valid extension certificate";
    case "test-key":
      return "signed with a test key outside a test setup";
    case "unknown-signer":
    case "invalid-signature":
      return "certificate isn't signed by Avrik";
  }
}
