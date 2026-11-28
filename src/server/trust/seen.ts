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

import { describeError } from "../shared/log-error";
import { canonicalJson } from "./canonical";
import type { KeyCache } from "./seal";
import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

type Counters = Record<string, Record<string, number>>;

/** Not a database: the number of times an operator replaced the counters on purpose. */
const EPOCH = "#epoch";

export function stateDirectory(env: Record<string, string | undefined> = process.env): string {
  if (env.CORE_PLATFORM_STATE_DIR) return resolve(env.CORE_PLATFORM_STATE_DIR);
  if (env.CORE_PLATFORM_MASTER_KEY_FILE) return dirname(resolve(env.CORE_PLATFORM_MASTER_KEY_FILE));
  return resolve(".core-platform");
}

export class SeenFile {
  readonly path: string;
  #counters: Counters | undefined;
  #pending: ReturnType<typeof setTimeout> | undefined;
  #keys: KeyCache | undefined;

  constructor(directory: string) {
    this.path = join(directory, "seen.json");
  }

  #mac(keys: KeyCache, counters: Counters, version = keys.current.version): string {
    const key = keys.purpose("local", version);
    if (!key) return "";
    const mac = createHmac("sha256", key)
      .update(canonicalJson(["core-platform/seen/v1", counters]))
      .digest("base64url");
    return `${version}.${mac}`;
  }

  #stamp = -1;

  #read(keys: KeyCache): Counters | null {
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as { counters?: Counters; mac?: string };
      // Written under whichever key version was current then: after a rotation, still the old one.
      const actual = Buffer.from(String(parsed.mac ?? ""));
      const expected = Buffer.from(this.#mac(keys, parsed.counters ?? {}, Number(String(parsed.mac).split(".")[0])));
      if (expected.length > 0 && expected.length === actual.length && timingSafeEqual(expected, actual))
        return parsed.counters ?? {};
      console.warn(`[core-platform] trust: ${this.path} doesn't verify, so it's ignored.`);
    } catch {
      console.warn(`[core-platform] trust: ${this.path} can't be read, so it's ignored.`);
    }
    return null;
  }

  /**
   * The counters, read again whenever the file changed on disk: another process sharing the folder may have seen
   * more, and an operator's \`trust accept-restore\` or \`repair\` lowers them on purpose. That's told apart by its
   * epoch, which only those raise: a file with a later epoch replaces what this process holds, any other is merged.
   */
  #load(keys: KeyCache): Counters {
    const stamp = existsSync(this.path) ? statSync(this.path).mtimeMs : 0;
    if (this.#counters && stamp === this.#stamp) return this.#counters;
    const read = stamp ? this.#read(keys) : null;
    this.#stamp = stamp;
    if (!this.#counters || !read) {
      this.#counters ??= read ?? {};
      return this.#counters;
    }
    const epoch = (counters: Counters) => counters[EPOCH]?.n ?? 0;
    if (epoch(read) > epoch(this.#counters)) {
      this.#counters = read;
      return this.#counters;
    }
    for (const [database, entries] of Object.entries(read)) {
      const mine = this.#counters[database] ?? {};
      this.#counters[database] = mine;
      for (const [key, value] of Object.entries(entries)) if ((mine[key] ?? 0) < value) mine[key] = value;
    }
    return this.#counters;
  }

  /** Every key this instance has a counter for, in one database. */
  keysOf(keys: KeyCache, database: string): string[] {
    return Object.keys(this.#load(keys)[database] ?? {});
  }

  get(keys: KeyCache, database: string, key: string): number {
    return this.#load(keys)[database]?.[key] ?? 0;
  }

  record(keys: KeyCache, database: string, key: string, seq: number): void {
    const counters = this.#load(keys);
    const entry = counters[database] ?? {};
    counters[database] = entry;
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
    counters[EPOCH] = { n: (counters[EPOCH]?.n ?? 0) + 1 };
    this.#keys = keys;
    this.flush();
  }

  flush(): void {
    if (this.#pending) clearTimeout(this.#pending);
    this.#pending = undefined;
    const keys = this.#keys;
    if (!keys || !this.#counters) return;
    try {
      // What another process wrote since is merged first, so this write doesn't undo it.
      const counters = this.#load(keys);
      mkdirSync(dirname(this.path), { recursive: true });
      const temporary = `${this.path}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ counters, mac: this.#mac(keys, counters) }), { mode: 0o600 });
      renameSync(temporary, this.path);
      this.#stamp = statSync(this.path).mtimeMs;
    } catch (error) {
      console.error("[core-platform] trust: couldn't write", this.path, describeError(error));
    }
  }
}

/**
 * Why the state folder can't hold what this instance has seen, or null. A console that can't write it starts every
 * time with no memory, so a database put back from an older copy would go unnoticed.
 */
export function stateFolderProblem(directory = stateDirectory()): string | null {
  const probe = join(directory, `.write-check.${process.pid}`);
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(probe, "", { mode: 0o600 });
    rmSync(probe, { force: true });
    return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return `The state folder ${directory} can't be written${code ? ` (${code})` : ""}.`;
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
