/**
 * The public keys license keys are verified with (docs/licensing.md, section 4). core-platform carries none: each
 * product passes the keys its licenses are signed with, and so does each extension, for its own feature.
 *
 * - **Trusted keys**: `createConsole({ licensing: { publicKeys } })` and an extension's `licensing.publicKeys` add
 *   them for the process, when the console is built. The operator CLI reads them from
 *   `CORE_PLATFORM_LICENSE_PUBLIC_KEYS`, a JWK set as JSON, since it has no console.
 * - **Test keys**: `CORE_PLATFORM_LICENSE_TEST_KEYS`, a JWK set as JSON, read only outside production or with
 *   `CORE_PLATFORM_ALLOW_TEST_LICENSES=1`. Their ids start with `test-`, and trusted keys' ids never do.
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

/** A JWK set as a product or extension passes it. */
export type JsonWebKeySet = { keys: Record<string, unknown>[] };

export const PUBLIC_KEYS_VARIABLE = "CORE_PLATFORM_LICENSE_PUBLIC_KEYS";
export const TEST_KEYS_VARIABLE = "CORE_PLATFORM_LICENSE_TEST_KEYS";
export const ALLOW_TEST_LICENSES_VARIABLE = "CORE_PLATFORM_ALLOW_TEST_LICENSES";
export const TEST_KID_PREFIX = "test-";

type Env = Record<string, string | undefined>;

/** The keys this process trusts, by kid, from the product and its extensions. */
const trusted = new Map<string, LicensePublicKey>();

/** Whether this process accepts test keys from the environment. */
export function testKeysAllowed(env: Env = process.env): boolean {
  return env.NODE_ENV !== "production" || env[ALLOW_TEST_LICENSES_VARIABLE] === "1";
}

/**
 * Checks a JWK set's shape. With `test: true` every key id must start with `test-`, and with `test: false` none may;
 * keys a caller passes directly, such as the shared fixtures', may be either.
 */
export function parseKeySet(value: unknown, source: string, options: { test?: boolean } = {}): LicensePublicKey[] {
  const keys = (value as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(keys)) throw new Error(`${source} must be a JWK set: { "keys": [...] }.`);
  return keys.map((key, index) => {
    const jwk = key as Partial<LicensePublicKey> | null;
    if (jwk?.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string" || typeof jwk.kid !== "string")
      throw new Error(`${source}: key ${index + 1} must be an Ed25519 public key (kty OKP, crv Ed25519) with a kid.`);
    if ("d" in (jwk as object)) throw new Error(`${source}: key ${jwk.kid} is a private key. Pass public keys only.`);
    if (options.test === true && !jwk.kid.startsWith(TEST_KID_PREFIX))
      throw new Error(`${source}: test key ids must start with "${TEST_KID_PREFIX}", and "${jwk.kid}" doesn't.`);
    if (options.test === false && jwk.kid.startsWith(TEST_KID_PREFIX))
      throw new Error(`${source}: "${jwk.kid}" is a test key id. Pass test keys in ${TEST_KEYS_VARIABLE}.`);
    return { kty: "OKP", crv: "Ed25519", x: jwk.x, kid: jwk.kid, use: "sig", alg: "EdDSA" };
  });
}

/**
 * Trusts a product's or an extension's license public keys in this process. The same key may be added again; a
 * different key under a kid already trusted is refused, so one source can't replace another's key.
 */
export function trustLicenseKeys(set: unknown, source: string): void {
  const keys = parseKeySet(set, source, { test: false });
  for (const key of keys) {
    const known = trusted.get(key.kid);
    if (known && known.x !== key.x)
      throw new Error(`${source}: the license key id "${key.kid}" is already trusted with a different key.`);
  }
  for (const key of keys) trusted.set(key.kid, key);
}

/** For tests: forget the trusted keys. */
export function forgetTrustedLicenseKeys(): void {
  trusted.clear();
}

/** The keys the product and its extensions passed. */
export function trustedKeys(): LicensePublicKey[] {
  return [...trusted.values()];
}

function fromVariable(env: Env, name: string, test: boolean): LicensePublicKey[] {
  const raw = env[name];
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${name} isn't valid JSON. Set it to a JWK set: { "keys": [...] }.`);
  }
  return parseKeySet(parsed, name, { test });
}

/** The test keys from the environment, or none when this process doesn't accept them. Throws on a bad value. */
export function testKeysFromEnv(env: Env = process.env): LicensePublicKey[] {
  if (!testKeysAllowed(env)) return [];
  return fromVariable(env, TEST_KEYS_VARIABLE, true);
}

/** For the operator CLI: trusts the keys in CORE_PLATFORM_LICENSE_PUBLIC_KEYS. Throws on a bad value. */
export function trustKeysFromEnv(env: Env = process.env): number {
  const keys = fromVariable(env, PUBLIC_KEYS_VARIABLE, false);
  if (keys.length > 0) trustLicenseKeys({ keys }, PUBLIC_KEYS_VARIABLE);
  return keys.length;
}

/** The keys this process accepts: the trusted ones, plus test keys where allowed. */
export function acceptedKeys(env: Env = process.env): LicensePublicKey[] {
  return [...trustedKeys(), ...testKeysFromEnv(env)];
}
