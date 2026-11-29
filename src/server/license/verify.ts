/**
 * License key verification (feature 009, contracts/license-key.md, research R1). A license key is a compact JWS
 * signed with Ed25519. Verification is pure: no network and no database (FR-001, FR-040). Checks run in the
 * contract's order, and the first failure is the reason.
 */
import "server-only";

import { compactVerify, decodeProtectedHeader, importJWK } from "jose";
import { z } from "zod";

import { type JsonWebKeySet, type LicensePublicKey, parseKeySet, TEST_KID_PREFIX, trustedKeys } from "./keys";
import { licenseStage, MAX_STAGE_DAYS, termDates } from "./stage";

export const LICENSE_TYPE = "avrik-license+jwt";
/** A key's start may be this far in the future, for clock differences (spec edge case). */
export const CLOCK_TOLERANCE_MS = 5 * 60_000;
const FORBIDDEN_HEADERS = ["crit", "jku", "jwk", "x5u", "x5c"] as const;

export type LicenseRefusal =
  | "malformed"
  | "unknown-signer"
  | "invalid-signature"
  | "wrong-scope"
  | "not-yet-valid"
  | "ended";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The same bound as go/licensing, so both runtimes refuse the same keys.
const limit = z.number().int().min(1).max(2_147_483_647);
const days = z.number().int().min(0).max(MAX_STAGE_DAYS);

const claimsSchema = z
  .object({
    iss: z.literal("avrik"),
    jti: z.string().min(1).max(100),
    sub: z.string().min(1),
    customer: z.string().min(1).max(200),
    scope: z.union([
      z.object({ org: z.string().regex(UUID) }).strict(),
      z.object({ installation: z.string().regex(UUID) }).strict(),
    ]),
    edition: z.enum(["pro", "enterprise"]),
    modules: z
      .record(z.string().min(1), z.object({ seats: limit.optional(), apps: limit.optional() }))
      .refine((modules) => Object.keys(modules).length > 0),
    iat: z.number(),
    nbf: z.number(),
    exp: z.number(),
    grace_days: days.optional(),
    read_only_days: days.optional(),
  })
  .refine((claims) => claims.exp > claims.nbf);

export type LicenseClaims = z.infer<typeof claimsSchema>;

/** A verified key's terms (contracts/license-key.md, "Verification"). */
export type VerifiedLicense = {
  claims: LicenseClaims;
  kid: string;
  /** Signed by a test key. */
  test: boolean;
  licenseId: string;
  customer: string;
  edition: "pro" | "enterprise";
  scope: { org: string } | { installation: string };
  modules: Record<string, { seats?: number | undefined; apps?: number | undefined }>;
  startsAt: Date;
  endsAt: Date;
  graceDays: number;
  readOnlyDays: number;
  readOnlyAt: Date;
  lockedAt: Date;
};

export type VerifyResult =
  | { ok: true; license: VerifiedLicense }
  /** `license` is present when only the date failed (`ended`), so an ended key still shows as locked. */
  | { ok: false; reason: LicenseRefusal; license?: VerifiedLicense };

export type VerifyOptions = {
  keys: LicensePublicKey[];
  /** The org or installation the key must name, when given. */
  scope?: { org?: string | undefined; installation?: string | undefined };
  now?: Date | undefined;
};

function decodePayload(token: string): unknown {
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return null;
  try {
    return JSON.parse(Buffer.from(parts[1] as string, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

/** Verifies a key against the given public keys. The internal form, which the store and the snapshot use. */
export async function verifyKey(token: string, options: VerifyOptions): Promise<VerifyResult> {
  const now = options.now ?? new Date();
  const trimmed = token.trim();
  // 1. malformed: the shape, the header and the claims.
  let header: Record<string, unknown>;
  try {
    header = decodeProtectedHeader(trimmed) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (header.alg !== "EdDSA" || header.typ !== LICENSE_TYPE || typeof header.kid !== "string" || !header.kid)
    return { ok: false, reason: "malformed" };
  if (FORBIDDEN_HEADERS.some((name) => name in header)) return { ok: false, reason: "malformed" };
  const parsed = claimsSchema.safeParse(decodePayload(trimmed));
  if (!parsed.success) return { ok: false, reason: "malformed" };
  const claims = parsed.data;
  // 2. unknown-signer.
  const kid = header.kid;
  const jwk = options.keys.find((key) => key.kid === kid);
  if (!jwk) return { ok: false, reason: "unknown-signer" };
  // 3. invalid-signature.
  try {
    const key = await importJWK({ kty: jwk.kty, crv: jwk.crv, x: jwk.x }, "EdDSA");
    await compactVerify(trimmed, key, { algorithms: ["EdDSA"] });
  } catch {
    return { ok: false, reason: "invalid-signature" };
  }
  // 4. wrong-scope.
  const scope = claims.scope;
  if ("org" in scope && options.scope?.org !== undefined && scope.org !== options.scope.org)
    return { ok: false, reason: "wrong-scope" };
  if (
    "installation" in scope &&
    options.scope?.installation !== undefined &&
    scope.installation !== options.scope.installation
  )
    return { ok: false, reason: "wrong-scope" };
  const dates = termDates({
    endsAt: new Date(claims.exp * 1000),
    graceDays: claims.grace_days,
    readOnlyDays: claims.read_only_days,
  });
  const license: VerifiedLicense = {
    claims,
    kid,
    test: kid.startsWith(TEST_KID_PREFIX),
    licenseId: claims.jti,
    customer: claims.customer,
    edition: claims.edition,
    scope,
    modules: claims.modules,
    startsAt: new Date(claims.nbf * 1000),
    endsAt: dates.endsAt as Date,
    graceDays: dates.graceDays,
    readOnlyDays: dates.readOnlyDays,
    readOnlyAt: dates.readOnlyAt as Date,
    lockedAt: dates.lockedAt as Date,
  };
  // 5. not-yet-valid, with the clock tolerance.
  if (license.startsAt.getTime() > now.getTime() + CLOCK_TOLERANCE_MS) return { ok: false, reason: "not-yet-valid" };
  // 6. ended: at or after lockedAt.
  if (now.getTime() >= license.lockedAt.getTime()) return { ok: false, reason: "ended", license };
  return { ok: true, license };
}

export type { JsonWebKeySet } from "./keys";

/** The result of {@link verifyLicense} (contracts/server.md). */
export type LicenseCheck =
  | {
      licensed: true;
      stage: "active" | "expiring" | "grace" | "read-only";
      endsAt: Date;
      nextStageAt: Date;
      limits: { seats?: number; apps?: number };
      edition: "pro" | "enterprise";
      licenseId: string;
      customer: string;
    }
  | { licensed: false; reason: LicenseRefusal | "module-not-covered" };

/**
 * Checks a license key for a paid module's own code. It accepts the keys the product and its extensions passed to the
 * console, plus `publicKeys` and `testKeys` when the caller passes them; the environment's test keys are never read
 * here. No network and no database.
 */
export async function verifyLicense(
  key: string,
  options: {
    module: string;
    orgId?: string | undefined;
    installationId?: string | undefined;
    now?: Date | undefined;
    /** The product's license public keys, when this process has no console that trusts them. */
    publicKeys?: JsonWebKeySet | undefined;
    testKeys?: JsonWebKeySet | undefined;
  },
): Promise<LicenseCheck> {
  const now = options.now ?? new Date();
  const keys: LicensePublicKey[] = [
    ...trustedKeys(),
    ...(options.publicKeys ? parseKeySet(options.publicKeys, "publicKeys", { test: false }) : []),
    ...(options.testKeys ? parseKeySet(options.testKeys, "testKeys") : []),
  ];
  const result = await verifyKey(key, {
    keys,
    scope: { org: options.orgId, installation: options.installationId },
    now,
  });
  if (!result.ok) return { licensed: false, reason: result.reason };
  const { license } = result;
  const limits = license.modules[options.module];
  if (!limits) return { licensed: false, reason: "module-not-covered" };
  const { stage, nextStageAt } = licenseStage(
    { endsAt: license.endsAt, graceDays: license.graceDays, readOnlyDays: license.readOnlyDays },
    now,
  );
  return {
    licensed: true,
    stage: stage as "active" | "expiring" | "grace" | "read-only",
    endsAt: license.endsAt,
    nextStageAt: nextStageAt as Date,
    limits: {
      ...(limits.seats !== undefined ? { seats: limits.seats } : {}),
      ...(limits.apps !== undefined ? { apps: limits.apps } : {}),
    },
    edition: license.edition,
    licenseId: license.licenseId,
    customer: license.customer,
  };
}
