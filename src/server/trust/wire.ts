/**
 * The byte layouts backends read and write (docs/authz.md, "Backends and the database"): signed messages, the bundle
 * encryption and the key formats. Go (`go/trust`) and Python (`avrik_core_platform.trust`) implement the same, and the
 * shared fixtures in `tests/fixtures/trust/` prove all three agree.
 *
 * Every signed message is a list of fields, each written as its length (4 bytes, big-endian) and its UTF-8 bytes, so
 * no field can run into the next. The first field names the format, so a signature for one kind of message can't be
 * used as another.
 */
import "server-only";

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
  randomBytes,
  sign,
  verify,
} from "node:crypto";

export const PUBLISHED_FORMAT = "core-platform/published/v1";
export const INBOX_FORMAT = "core-platform/inbox/v1";
export const BUNDLE_AAD_FORMAT = "core-platform/bundle/v1";

/** The `previous` of a stream's first batch. */
export const FIRST_PREVIOUS = "0".repeat(64);

/** The fields of a signed message, each length-prefixed. */
export function message(...fields: (string | number)[]): Buffer {
  const parts: Buffer[] = [];
  for (const field of fields) {
    const bytes = Buffer.from(String(field), "utf8");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    parts.push(length, bytes);
  }
  return Buffer.concat(parts);
}

export const manifestMessage = (keyVersion: number, body: string) =>
  message(PUBLISHED_FORMAT, "manifest", keyVersion, body);

export const bundleMessage = (orgId: string, version: number, keyVersion: number, nonce: string, payload: string) =>
  message(PUBLISHED_FORMAT, "bundle", orgId, version, keyVersion, nonce, payload);

export const keysMessage = (version: number, keyVersion: number, jwks: string) =>
  message(PUBLISHED_FORMAT, "keys", version, keyVersion, jwks);

export const inboxMessage = (
  backendId: string,
  stream: string,
  batch: number,
  kind: string,
  previous: string,
  payload: string,
) => message(INBOX_FORMAT, backendId, stream, batch, kind, previous, payload);

/** What the manifest names a bundle by: the SHA-256 of its signature, in hex. */
export function bundleDigest(signature: string): string {
  return createHash("sha256").update(signature, "utf8").digest("hex");
}

/** What links a batch to the one before it: the SHA-256 of the previous batch's signature, in hex. */
export function batchLink(signature: string): string {
  return createHash("sha256").update(signature, "utf8").digest("hex");
}

/** The manifest's body: what backends act on once its signature verifies. */
export type ManifestBody = {
  /** Milliseconds since the epoch. */
  issued: number;
  expires: number;
  /** Each org's bundle version, whether it's locked, and the SHA-256 (hex) of its bundle's signature. */
  orgs: Record<string, { v: number; locked: boolean; s: string }>;
  /** The published key set's version. */
  keys: number;
  /** The registered backends' ids. */
  backends: string[];
};

// Ed25519 keys from their raw 32 bytes, through the fixed DER prefixes Node needs.
const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

export function ed25519Private(seed: Uint8Array): KeyObject {
  return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });
}

export function ed25519Public(raw: Uint8Array): KeyObject {
  return createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: "der", type: "spki" });
}

/** The raw 32-byte public key, from a public or a private key. */
export function rawPublic(key: KeyObject): Buffer {
  const der = (key.type === "private" ? createPublicKey(key) : key).export({ format: "der", type: "spki" });
  return Buffer.from(der.subarray(der.length - 32));
}

export function signMessage(privateKey: KeyObject, data: Buffer): string {
  return sign(null, data, privateKey).toString("base64url");
}

export function verifyMessage(publicKey: KeyObject, data: Buffer, signature: string): boolean {
  try {
    const bytes = Buffer.from(signature, "base64url");
    return bytes.length === 64 && verify(null, data, publicKey, bytes);
  } catch {
    return false;
  }
}

const bundleAad = (orgId: string, version: number) => message(BUNDLE_AAD_FORMAT, orgId, version);

/** AES-256-GCM under the bundle read key, bound to the org and version. The payload is ciphertext then tag. */
export function encryptBundle(
  key: Uint8Array,
  orgId: string,
  version: number,
  plaintext: string,
  nonce: Buffer = randomBytes(12),
): { nonce: string; payload: string } {
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(bundleAad(orgId, version));
  const sealed = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { nonce: nonce.toString("base64url"), payload: sealed.toString("base64url") };
}

/** The bundle's JSON, or null when it doesn't decrypt for this org and version. */
export function decryptBundle(
  key: Uint8Array,
  orgId: string,
  version: number,
  nonce: string,
  payload: string,
): string | null {
  try {
    const bytes = Buffer.from(payload, "base64url");
    if (bytes.length < 16) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"));
    decipher.setAAD(bundleAad(orgId, version));
    decipher.setAuthTag(bytes.subarray(bytes.length - 16));
    return Buffer.concat([decipher.update(bytes.subarray(0, bytes.length - 16)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** A backend's bundle read key: `cbk1.<version>.<base64url>`. Secret. */
export const formatBundleKey = (version: number, key: Uint8Array) =>
  `cbk1.${version}.${Buffer.from(key).toString("base64url")}`;

/** A backend's signing key: `cbs1.<base64url of the 32-byte seed>`. Secret. */
export const formatBackendKey = (seed: Uint8Array) => `cbs1.${Buffer.from(seed).toString("base64url")}`;

/** A backend's public key as the console stores it: `cpb1.<base64url>`. */
export const formatBackendPublic = (raw: Uint8Array) => `cpb1.${Buffer.from(raw).toString("base64url")}`;

export function parseBackendPublic(value: string): KeyObject | null {
  const match = /^cpb1\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!match) return null;
  const raw = Buffer.from(match[1] as string, "base64url");
  return raw.length === 32 ? ed25519Public(raw) : null;
}

export function parseBackendKey(value: string): KeyObject | null {
  const match = /^cbs1\.([A-Za-z0-9_-]{43})$/.exec(value.trim());
  if (!match) return null;
  const seed = Buffer.from(match[1] as string, "base64url");
  return seed.length === 32 ? ed25519Private(seed) : null;
}
