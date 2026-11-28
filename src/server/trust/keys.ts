/**
 * The installation key: 32 random bytes held outside the database, from which every protection's key is derived.
 * A keyring holds one or more versions; the highest is current, and older ones keep verifying what they produced
 * until a rotation has moved everything to the new one.
 *
 * Keys are written `cpk1.<version>.<base64url>`, or wrapped by a cloud key service as `cpw1.…` (./wrapped.ts). The
 * default provider reads them from `CORE_PLATFORM_MASTER_KEY` (comma-separated) or from the file
 * `CORE_PLATFORM_MASTER_KEY_FILE` names (one per line), unwrapping wrapped ones once. Outside production, with
 * neither set, it creates `./.core-platform/master.key` so development needs no setup.
 */
import "server-only";

import { KeyUnavailableError } from "./key-error";
import type { KeyServiceResolver } from "./key-services";
import { bindings, isWrapped, parseWrapped, type UnwrapOptions, unwrapAll } from "./wrapped";
import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type InstallationKey = { version: number; key: Uint8Array };
/** One or more key versions. The highest version is current. */
export type Keyring = InstallationKey[];

export type KeyProvider = {
  /** A short name for messages and `trust status`, such as "environment". */
  id: string;
  /** Called once per process. Throws KeyUnavailableError with a plain-language reason. */
  load(): Promise<Keyring>;
  /** Where the last load found the key, for `trust status`, such as "aws-kms arn:aws:kms:…". */
  source?(): string | undefined;
};

export { KeyUnavailableError } from "./key-error";

export const KEY_PURPOSES = ["password", "seal", "policy", "audit", "bundle-read", "publish", "local"] as const;
export type KeyPurpose = (typeof KEY_PURPOSES)[number];

const KEY_PATTERN = /^cpk1\.([1-9][0-9]{0,5})\.([A-Za-z0-9_-]{43})$/;
export const DEVELOPMENT_KEY_PATH = ".core-platform/master.key";

/** Formats a key for a file or an environment variable. */
export function formatKey(key: InstallationKey): string {
  return `cpk1.${key.version}.${Buffer.from(key.key).toString("base64url")}`;
}

/** A new random key. */
export function generateInstallationKey(version = 1): InstallationKey {
  return { version, key: new Uint8Array(randomBytes(32)) };
}

/** The entries in a keyring's text: separated by commas or new lines, with `#` comments. */
function keyringEntries(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/#.*$/, ""))
    .flatMap((line) => line.split(/[\s,]+/))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/** Parses keys separated by commas or new lines. Never includes key material in an error. */
export function parseKeyring(text: string, source: string): Keyring {
  const entries = keyringEntries(text);
  if (entries.length === 0) throw new KeyUnavailableError(`${source} holds no key.`);
  const keyring: Keyring = [];
  for (const [index, entry] of entries.entries()) {
    const match = KEY_PATTERN.exec(entry);
    if (!match) {
      throw new KeyUnavailableError(
        `Key ${index + 1} in ${source} isn't a core-platform key. Keys look like cpk1.<version>.<43 characters>; create one with \`core-platform trust init\`.`,
      );
    }
    const version = Number(match[1]);
    const key = new Uint8Array(Buffer.from(match[2] as string, "base64url"));
    if (key.length !== 32) throw new KeyUnavailableError(`Key ${index + 1} in ${source} isn't 32 bytes.`);
    if (keyring.some((existing) => existing.version === version)) {
      throw new KeyUnavailableError(`${source} has two keys with version ${version}.`);
    }
    keyring.push({ version, key });
  }
  return keyring.sort((a, b) => a.version - b.version);
}

/** The current (highest) version. */
export function currentKey(keyring: Keyring): InstallationKey {
  const key = keyring.at(-1);
  if (!key) throw new KeyUnavailableError("The keyring is empty.");
  return key;
}

/** Whether a keyring's text holds wrapped keys. Throws when it mixes wrapped and plain ones. */
export function keyringIsWrapped(text: string, source: string): boolean {
  const entries = keyringEntries(text);
  const wrapped = entries.filter(isWrapped).length;
  if (wrapped > 0 && wrapped < entries.length) {
    throw new KeyUnavailableError(
      `${source} mixes wrapped and plain keys. Wrap every version with \`core-platform trust wrap\`, or none.`,
    );
  }
  return wrapped > 0;
}

/**
 * Reads a keyring's text, unwrapping wrapped keys with the key service each one names. Each wrapped key must be bound
 * to the installation key of its version.
 */
export async function readKeyring(
  text: string,
  source: string,
  options: UnwrapOptions = {},
): Promise<{ keyring: Keyring; wrappedBy?: string }> {
  if (!keyringIsWrapped(text, source)) return { keyring: parseKeyring(text, source) };
  const entries = keyringEntries(text);
  const values = entries.map((entry, index) => parseWrapped(entry, `Key ${index + 1} in ${source}`));
  const versions = new Set<number>();
  for (const value of values) {
    if (value.version < 1) throw new KeyUnavailableError(`${source} has a wrapped key with version 0.`);
    if (versions.has(value.version))
      throw new KeyUnavailableError(`${source} has two keys with version ${value.version}.`);
    versions.add(value.version);
  }
  const secrets = await unwrapAll(
    values.map((value, index) => ({
      value,
      binding: bindings.installation(value.version),
      label: `Key ${index + 1} in ${source}`,
    })),
    options,
  );
  const keyring = values
    .map((value, index) => ({ version: value.version, key: secrets[index] as Uint8Array }))
    .sort((a, b) => a.version - b.version);
  const services = [...new Set(values.map((value) => `${value.provider} ${value.keyRef}`))];
  return { keyring, wrappedBy: services.join(", ") };
}

/**
 * Installation keys published with core-platform's own compose files, for running them locally. Anyone can read them,
 * so a production console refuses them unless `CORE_PLATFORM_ALLOW_DEVELOPMENT_SECRETS=1` says this is a demonstration.
 */
const PUBLISHED_DEVELOPMENT_KEYS = ["BzxxptsQRXqv5BlOg7jtIleMwfYrYJXK_zRpntMIPXI"];

/** Whether published development keys and secrets are accepted: always outside production, and there on request. */
export function developmentSecretsAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV !== "production" || env.CORE_PLATFORM_ALLOW_DEVELOPMENT_SECRETS === "1";
}

function refusePublishedKey(keyring: Keyring, env: Record<string, string | undefined>): Keyring {
  if (developmentSecretsAllowed(env)) return keyring;
  if (keyring.some((key) => PUBLISHED_DEVELOPMENT_KEYS.includes(Buffer.from(key.key).toString("base64url")))) {
    throw new KeyUnavailableError(
      "The installation key is the development key published with core-platform's examples, which anyone can read. Create your own with `core-platform trust init`. For a local demonstration only, set CORE_PLATFORM_ALLOW_DEVELOPMENT_SECRETS=1.",
    );
  }
  return keyring;
}

/**
 * The default provider: `CORE_PLATFORM_MASTER_KEY`, then `CORE_PLATFORM_MASTER_KEY_FILE`, then (outside production
 * only) a development key file it creates. Wrapped keys are unwrapped with their key service, once.
 */
export function environmentKeys(
  env: Record<string, string | undefined> = process.env,
  options: {
    resolve?: KeyServiceResolver;
    retryWindowMs?: number;
    /** False for commands that must act on the real key, never one made up for development. */
    allowDevelopment?: boolean;
  } = {},
): KeyProvider {
  let source: string | undefined;
  const read = async (text: string, name: string, plain: string) => {
    const result = await readKeyring(text, name, options);
    source = result.wrappedBy ?? plain;
    return refusePublishedKey(result.keyring, env);
  };
  return {
    id: "environment",
    source: () => source,
    async load() {
      const inline = env.CORE_PLATFORM_MASTER_KEY?.trim();
      if (inline) return read(inline, "CORE_PLATFORM_MASTER_KEY", "CORE_PLATFORM_MASTER_KEY");
      const file = env.CORE_PLATFORM_MASTER_KEY_FILE?.trim();
      if (file) {
        let text: string;
        try {
          text = readFileSync(file, "utf8");
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          throw new KeyUnavailableError(
            `CORE_PLATFORM_MASTER_KEY_FILE names ${file}, which can't be read${code ? ` (${code})` : ""}.`,
          );
        }
        return read(text, file, `file ${file}`);
      }
      if (env.NODE_ENV === "production" || options.allowDevelopment === false) {
        throw new KeyUnavailableError(
          "No installation key. Set CORE_PLATFORM_MASTER_KEY or CORE_PLATFORM_MASTER_KEY_FILE; create a key with `core-platform trust init`.",
        );
      }
      const path = resolve(DEVELOPMENT_KEY_PATH);
      source = `development file ${path}`;
      return developmentKeyring(path);
    },
  };
}

/** Reads the development key file, creating it the first time. Never used in production. */
export function developmentKeyring(path: string): Keyring {
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${formatKey(generateInstallationKey())}\n`, { mode: 0o600, flag: "wx" });
    chmodSync(path, 0o600);
    console.warn(
      `[core-platform] trust: created a development installation key in ${path}. Never use it in production.`,
    );
  }
  return parseKeyring(readFileSync(path, "utf8"), path);
}

/** A purpose's 32-byte key, derived from one key version. Learning one purpose's key reveals no other. */
export function derive(key: InstallationKey, purpose: KeyPurpose): Buffer {
  return Buffer.from(hkdfSync("sha256", key.key, Buffer.alloc(0), `core-platform/${purpose}/v1`, 32));
}

/** A value that tells whether a configured key is this installation's, and reveals nothing useful about it. */
export function checkValue(key: InstallationKey): string {
  return createHmac("sha256", key.key).update("core-platform/check/v1").digest().subarray(0, 16).toString("base64url");
}

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");

/** The Ed25519 publishing key pair for a key version. Its public half is the root value backends pin. */
export function publishingKeys(key: InstallationKey): { privateKey: KeyObject; publicKey: KeyObject } {
  const seed = derive(key, "publish");
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

/** The raw 32-byte Ed25519 public key. */
export function rawPublicKey(publicKey: KeyObject): Buffer {
  const der = publicKey.export({ format: "der", type: "spki" });
  return Buffer.from(der.subarray(der.length - 32));
}

/** The root public value backends pin: `cpp1.<version>.<base64url of the raw public key>`. Not a secret. */
export function rootPublicValue(key: InstallationKey): string {
  return `cpp1.${key.version}.${rawPublicKey(publishingKeys(key).publicKey).toString("base64url")}`;
}

/** A short, non-secret fingerprint for messages. */
export function fingerprint(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}
