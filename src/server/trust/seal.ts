/**
 * Seals, digests and statements.
 *
 * - A **seal** is an HMAC over a row's table, primary key and sealed fields, under the `seal` key of one key version:
 *   `s1.<key version>.<base64url>`. Only someone holding the installation key can make one, and a seal copied to
 *   another row, table or set of values doesn't verify.
 * - A state key's **digest** is the sum, modulo 2^256, of one keyed element per sealed row under it. Elements are
 *   keyed, so nobody without the key can predict them or find rows whose elements add up to a given digest. A sum can
 *   be updated for each change without reading every row, and recomputing it from the rows proves none was added,
 *   removed or put back from an earlier time.
 * - A **statement** is an HMAC over the state key, its change counter and its digest: `t1.<key version>.<base64url>`.
 */
import "server-only";

import { canonicalColumnValue, canonicalJson } from "./canonical";
import { currentKey, derive, type InstallationKey, type Keyring } from "./keys";
import type { SealedTable } from "./registry";
import { createHmac, timingSafeEqual } from "node:crypto";

type Row = Record<string, unknown>;

const SEAL = /^s1\.([1-9][0-9]{0,5})\.([A-Za-z0-9_-]{43})$/;
const STATEMENT = /^t1\.([1-9][0-9]{0,5})\.([A-Za-z0-9_-]{43})$/;
const MODULUS = BigInt(2) ** BigInt(256);
export const ZERO_DIGEST = "0".repeat(64);

/** Derived keys, computed once per key version and purpose. */
export class KeyCache {
  readonly #keyring: Keyring;
  readonly #cache = new Map<string, Buffer>();
  /**
   * The lowest key version whose seals and statements are accepted. An older version stays in the keyring while the
   * audit log's earlier segments and people's passwords still use it, but once nothing sealed is left on it, it no
   * longer vouches for access records: someone who learned that old key can't seal a record of their own with it.
   */
  readonly minSealVersion: number;

  constructor(keyring: Keyring, options: { minSealVersion?: number | undefined } = {}) {
    this.#keyring = keyring;
    const min = options.minSealVersion ?? 1;
    const current = currentKey(keyring).version;
    if (!Number.isInteger(min) || min < 1 || min > current) {
      throw new Error(
        `core-platform: the lowest accepted seal version must be a whole number from 1 to ${current}, the current key version`,
      );
    }
    this.minSealVersion = min;
  }

  get keyring(): Keyring {
    return this.#keyring;
  }

  get current(): InstallationKey {
    return currentKey(this.#keyring);
  }

  version(version: number): InstallationKey | undefined {
    return this.#keyring.find((key) => key.version === version);
  }

  /** A purpose's key for a version, or undefined when the keyring doesn't have that version. */
  purpose(purpose: Parameters<typeof derive>[1], version = this.current.version): Buffer | undefined {
    const id = `${version}:${purpose}`;
    let derived = this.#cache.get(id);
    if (!derived) {
      const key = this.version(version);
      if (!key) return undefined;
      derived = derive(key, purpose);
      this.#cache.set(id, derived);
    }
    return derived;
  }
}

/** The canonical bytes a seal covers. */
export function sealInput(table: SealedTable, row: Row): string {
  const key = table.primaryKey.map((property) => canonicalColumnValue(table.columns[property] as never, row[property]));
  const fields = table.sealed.map((property) => {
    const column = table.columns[property];
    if (!column) throw new Error(`${table.name} has no column ${property}`);
    if (!(property in row)) throw new Error(`${table.name}.${column.name} wasn't read, so the row can't be checked`);
    return canonicalColumnValue(column, row[property]);
  });
  return canonicalJson(["core-platform/seal/v1", table.name, key, fields]);
}

function mac(key: Buffer, input: string): Buffer {
  return createHmac("sha256", key).update(input).digest();
}

/** A seal for a row, under the current key version. */
export function sealRow(keys: KeyCache, table: SealedTable, row: Row): string {
  const version = keys.current.version;
  return `s1.${version}.${mac(keys.purpose("seal", version) as Buffer, sealInput(table, row)).toString("base64url")}`;
}

export type SealCheck = "ok" | "missing" | "malformed" | "unknown-key" | "retired-key" | "mismatch";

/** Whether a row's `seal` matches its fields. */
export function checkSeal(keys: KeyCache, table: SealedTable, row: Row): SealCheck {
  const seal = row.seal;
  if (seal === null || seal === undefined || seal === "") return "missing";
  const match = SEAL.exec(String(seal));
  if (!match) return "malformed";
  if (Number(match[1]) < keys.minSealVersion) return "retired-key";
  const key = keys.purpose("seal", Number(match[1]));
  if (!key) return "unknown-key";
  const expected = mac(key, sealInput(table, row));
  const actual = Buffer.from(match[2] as string, "base64url");
  return actual.length === expected.length && timingSafeEqual(actual, expected) ? "ok" : "mismatch";
}

/** A sealed row's digest element, as a 256-bit integer, under one key version. */
export function digestElement(
  keys: KeyCache,
  version: number,
  table: string,
  primaryKey: unknown[],
  seal: string,
): bigint {
  const key = keys.purpose("seal", version);
  if (!key) throw new Error(`The keyring has no key version ${version}`);
  const element = mac(key, canonicalJson(["core-platform/element/v1", table, primaryKey, seal]));
  return BigInt(`0x${element.toString("hex")}`);
}

export function addDigest(digest: string, element: bigint): string {
  return ((BigInt(`0x${digest}`) + element) % MODULUS).toString(16).padStart(64, "0");
}

export function subtractDigest(digest: string, element: bigint): string {
  return ((BigInt(`0x${digest}`) - element + MODULUS) % MODULUS).toString(16).padStart(64, "0");
}

function statementInput(key: string, seq: number, digest: string): string {
  return canonicalJson(["core-platform/state/v1", key, seq, digest]);
}

/** A signed statement over a state key's change counter and digest, under the given key version. */
export function signStatement(keys: KeyCache, version: number, key: string, seq: number, digest: string): string {
  const purposeKey = keys.purpose("seal", version);
  if (!purposeKey) throw new Error(`The keyring has no key version ${version}`);
  return `t1.${version}.${mac(purposeKey, statementInput(key, seq, digest)).toString("base64url")}`;
}

/** The key version a statement was made with, or null when it isn't a statement. */
export function statementVersion(statement: string | null | undefined): number | null {
  const match = statement ? STATEMENT.exec(statement) : null;
  return match ? Number(match[1]) : null;
}

export function checkStatement(
  keys: KeyCache,
  statement: string | null | undefined,
  key: string,
  seq: number,
  digest: string | null | undefined,
): SealCheck {
  if (!statement || !digest) return "missing";
  const match = STATEMENT.exec(statement);
  if (!match || !/^[0-9a-f]{64}$/.test(digest)) return "malformed";
  if (Number(match[1]) < keys.minSealVersion) return "retired-key";
  const purposeKey = keys.purpose("seal", Number(match[1]));
  if (!purposeKey) return "unknown-key";
  const expected = mac(purposeKey, statementInput(key, seq, digest));
  const actual = Buffer.from(match[2] as string, "base64url");
  return actual.length === expected.length && timingSafeEqual(actual, expected) ? "ok" : "mismatch";
}
