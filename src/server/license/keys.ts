/**
 * The public keys license keys are verified with (feature 009, research R2).
 *
 * - **Avrik's keys**: the same JWK set as `go/licensing/keys.json`, which Go embeds; a unit test fails if they differ.
 *   Keys are only added, so keys signed earlier stay valid. Until a maintainer adds Avrik's first public key from
 *   `platform-ops`, the set is empty and no production key verifies (`scripts/check-license-keys.ts` blocks a release).
 * - **Test keys**: `CORE_PLATFORM_LICENSE_TEST_KEYS`, a JWK set as JSON, read only outside production or with
 *   `CORE_PLATFORM_ALLOW_TEST_LICENSES=1`. Their ids start with `test-`.
 *
 * No private key, test or real, is ever in this repository.
 */
import "server-only";

export type LicensePublicKey = {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
  kid: string;
  use?: "sig";
  alg?: "EdDSA";
};

export type LicenseKeySet = { keys: LicensePublicKey[] };

/** Avrik's license public keys. Keep identical to `go/licensing/keys.json`. */
const AVRIK_LICENSE_KEYS: LicenseKeySet = { keys: [] };

export const TEST_KEYS_VARIABLE = "CORE_PLATFORM_LICENSE_TEST_KEYS";
export const ALLOW_TEST_LICENSES_VARIABLE = "CORE_PLATFORM_ALLOW_TEST_LICENSES";
export const TEST_KID_PREFIX = "test-";

export function avrikKeys(): LicensePublicKey[] {
  return AVRIK_LICENSE_KEYS.keys;
}

type Env = Record<string, string | undefined>;

/** Whether this process accepts test keys from the environment (research R2). */
export function testKeysAllowed(env: Env = process.env): boolean {
  return env.NODE_ENV !== "production" || env[ALLOW_TEST_LICENSES_VARIABLE] === "1";
}

/** Checks a JWK set's shape. Test keys must carry a `test-` id. */
export function parseKeySet(value: unknown, source: string, options: { test: boolean }): LicensePublicKey[] {
  const keys = (value as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(keys)) throw new Error(`${source} must be a JWK set: { "keys": [...] }.`);
  return keys.map((key, index) => {
    const jwk = key as Partial<LicensePublicKey> | null;
    if (jwk?.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string" || typeof jwk.kid !== "string")
      throw new Error(`${source}: key ${index + 1} must be an Ed25519 public key (kty OKP, crv Ed25519) with a kid.`);
    if ("d" in (jwk as object)) throw new Error(`${source}: key ${jwk.kid} is a private key. Pass public keys only.`);
    if (options.test && !jwk.kid.startsWith(TEST_KID_PREFIX))
      throw new Error(`${source}: test key ids must start with "${TEST_KID_PREFIX}", and "${jwk.kid}" doesn't.`);
    return { kty: "OKP", crv: "Ed25519", x: jwk.x, kid: jwk.kid, use: "sig", alg: "EdDSA" };
  });
}

/** The test keys from the environment, or none when this process doesn't accept them. Throws on a bad value. */
export function testKeysFromEnv(env: Env = process.env): LicensePublicKey[] {
  const raw = env[TEST_KEYS_VARIABLE];
  if (!raw || !testKeysAllowed(env)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${TEST_KEYS_VARIABLE} isn't valid JSON. Set it to a JWK set: { "keys": [...] }.`);
  }
  return parseKeySet(parsed, TEST_KEYS_VARIABLE, { test: true });
}

/** The keys this process accepts: Avrik's, plus test keys where allowed. */
export function acceptedKeys(env: Env = process.env): LicensePublicKey[] {
  return [...avrikKeys(), ...testKeysFromEnv(env)];
}
