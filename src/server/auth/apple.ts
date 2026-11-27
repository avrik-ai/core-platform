/**
 * Sign in with Apple's client secret (docs/auth.md, "Apple"): Apple wants a short-lived ES256 JWT, signed with the .p8
 * key it issued, instead of a fixed secret. core-platform makes it from the Team ID, Key ID and key, and makes a new one
 * well before the last one expires, so the operator never handles it. Apple accepts at most six months; these last 30
 * days and are renewed with 7 left.
 */
import "server-only";

import { SignInConfigError } from "./sign-in-methods";
import { createPrivateKey, type KeyObject, sign } from "node:crypto";
import { readFileSync } from "node:fs";

export type AppleOptions = {
  /** The Services ID registered for web sign-in, such as `com.example.console`. */
  clientId: string;
  /** The 10-character Team ID. */
  teamId: string;
  /** The 10-character ID of the Sign in with Apple key. */
  keyId: string;
  /** The .p8 key's text, or set `privateKeyFile` instead. */
  privateKey?: string;
  privateKeyFile?: string;
  /** For an iOS app signing in with the same Apple ID setup: its bundle ID, accepted as the token's audience too. */
  appBundleId?: string;
};

export const APPLE_ORIGIN = "https://appleid.apple.com";
export const APPLE_SECRET_LIFETIME_S = 30 * 24 * 3600;
export const APPLE_SECRET_RENEW_S = 7 * 24 * 3600;
const TEN = /^[A-Z0-9]{10}$/;

/** Checks Apple's settings and reads its key. Throws SignInConfigError, one line naming the setting. */
export function appleKey(options: AppleOptions): KeyObject {
  if (!options.clientId?.trim()) throw new SignInConfigError("Sign-in with apple needs its Services ID as clientId.");
  if (!TEN.test(options.teamId ?? "")) {
    throw new SignInConfigError(
      "Sign-in with apple needs teamId, the 10-character Team ID from Apple's developer site.",
    );
  }
  if (!TEN.test(options.keyId ?? "")) {
    throw new SignInConfigError("Sign-in with apple needs keyId, the 10-character ID of its Sign in with Apple key.");
  }
  let text = options.privateKey;
  if (!text && options.privateKeyFile) {
    try {
      text = readFileSync(options.privateKeyFile, "utf8");
    } catch {
      throw new SignInConfigError(`Sign-in with apple: the key file ${options.privateKeyFile} can't be read.`);
    }
  }
  if (!text?.trim()) throw new SignInConfigError("Sign-in with apple needs its .p8 private key, inline or as a file.");
  let key: KeyObject;
  try {
    // A key pasted into one line of an environment setting keeps its line breaks as "\n".
    key = createPrivateKey(text.includes("\\n") ? text.replaceAll("\\n", "\n") : text);
  } catch {
    throw new SignInConfigError("Sign-in with apple: its private key isn't a .p8 key Apple issued.");
  }
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new SignInConfigError("Sign-in with apple: its private key isn't a P-256 key, as Apple's .p8 keys are.");
  }
  return key;
}

const b64 = (value: object | Buffer) =>
  (Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value))).toString("base64url");

/** A client secret for Apple's token endpoint, issued at `now` (seconds). */
export function appleClientSecret(options: AppleOptions, key: KeyObject, now: number): string {
  const header = { alg: "ES256", kid: options.keyId };
  const claims = {
    iss: options.teamId,
    iat: now,
    exp: now + APPLE_SECRET_LIFETIME_S,
    aud: APPLE_ORIGIN,
    sub: options.clientId,
  };
  const input = `${b64(header)}.${b64(claims)}`;
  const signature = sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" });
  return `${input}.${b64(signature)}`;
}

/** The client secret to use now: the current one, or a new one once it has fewer than 7 days left. */
export function appleSecretSource(options: AppleOptions, clock: () => number = () => Math.floor(Date.now() / 1000)) {
  const key = appleKey(options);
  let current: { secret: string; issuedAt: number } | null = null;
  return () => {
    const now = clock();
    if (!current || current.issuedAt + APPLE_SECRET_LIFETIME_S - now < APPLE_SECRET_RENEW_S) {
      current = { secret: appleClientSecret(options, key, now), issuedAt: now };
    }
    return current.secret;
  };
}
