/**
 * What this console instance has seen of each state key's change counter, kept on its own disk outside the database
 * (docs/security.md). A database put back from an older backup has lower counters than the instance remembers, so
 * the instance refuses to authorize from it until an operator accepts the restore (`core-platform trust
 * accept-restore`). The file is `seen.json` in `CORE_PLATFORM_STATE_DIR` (by default the key file's folder, or
 * `./.core-platform`), with an HMAC under the `local` key, so editing it also needs the key.
 *
 * Counters are kept per database: the installation's id and the database's name. An instance that starts with no
 * file accepts what the database has.
 */
import "server-only";

import { sql } from "drizzle-orm";

import { canonicalJson } from "./canonical";
import type { KeyCache } from "./seal";
import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

type Counters = Record<string, Record<string, number>>;

export function stateDirectory(env: Record<string, string | undefined> = process.env): string {
  if (env.CORE_PLATFORM_STATE_DIR) return resolve(env.CORE_PLATFORM_STATE_DIR);
  if (env.CORE_PLATFORM_MASTER_KEY_FILE) return dirname(resolve(env.CORE_PLATFORM_MASTER_KEY_FILE));
  return resolve(".core-platform");
}

class SeenFile {
  readonly path: string;
  #counters: Counters | undefined;
  #pending: ReturnType<typeof setTimeout> | undefined;
  #keys: KeyCache | undefined;

  constructor(directory: string) {
    this.path = join(directory, "seen.json");
  }

  #mac(keys: KeyCache, counters: Counters): string {
    return createHmac("sha256", keys.purpose("local", keys.current.version) as Buffer)
      .update(canonicalJson(["core-platform/seen/v1", counters]))
      .digest("base64url");
  }

  #load(keys: KeyCache): Counters {
    if (this.#counters) return this.#counters;
    this.#counters = {};
    if (!existsSync(this.path)) return this.#counters;
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as { counters?: Counters; mac?: string };
      const expected = Buffer.from(this.#mac(keys, parsed.counters ?? {}));
      const actual = Buffer.from(String(parsed.mac ?? ""));
      if (expected.length === actual.length && timingSafeEqual(expected, actual))
        this.#counters = parsed.counters ?? {};
      else console.warn(`[core-platform] trust: ${this.path} doesn't verify, so it's ignored.`);
    } catch {
      console.warn(`[core-platform] trust: ${this.path} can't be read, so it's ignored.`);
    }
    return this.#counters;
  }

  get(keys: KeyCache, database: string, key: string): number {
    return this.#load(keys)[database]?.[key] ?? 0;
  }

  record(keys: KeyCache, database: string, key: string, seq: number): void {
    const counters = this.#load(keys);
    const entry = (counters[database] ??= {});
    if ((entry[key] ?? 0) >= seq) return;
    entry[key] = seq;
    this.#keys = keys;
    this.#pending ??= setTimeout(() => this.flush(), 1_000);
    this.#pending.unref?.();
  }

  /** Accepts the database's counters as they are, after an intended restore. */
  replace(keys: KeyCache, database: string, values: Record<string, number>): void {
    const counters = this.#load(keys);
    counters[database] = { ...values };
    this.#keys = keys;
    this.flush();
  }

  flush(): void {
    if (this.#pending) clearTimeout(this.#pending);
    this.#pending = undefined;
    const keys = this.#keys;
    if (!keys || !this.#counters) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const temporary = `${this.path}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ counters: this.#counters, mac: this.#mac(keys, this.#counters) }), {
        mode: 0o600,
      });
      renameSync(temporary, this.path);
    } catch (error) {
      console.error("[core-platform] trust: couldn't write", this.path, error instanceof Error ? error.message : error);
    }
  }
}

const files = new Map<string, SeenFile>();

export function seenFile(directory = stateDirectory()): SeenFile {
  let file = files.get(directory);
  if (!file) {
    file = new SeenFile(directory);
    files.set(directory, file);
  }
  return file;
}

const identities = new WeakMap<object, Promise<string>>();

/** The database's identity for the record: the installation's id and the database's name. */
export function databaseIdentity(db: { execute: (query: ReturnType<typeof sql>) => Promise<{ rows: unknown[] }> }) {
  let identity = identities.get(db);
  if (!identity) {
    identity = db
      .execute(sql`select (select id from core_platform.installation limit 1)::text || '/' || current_database() as id`)
      .then((result) => String((result.rows[0] as { id?: string } | undefined)?.id ?? "unknown"));
    identities.set(db, identity);
  }
  return identity;
}
