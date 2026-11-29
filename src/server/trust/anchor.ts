/**
 * Anchoring what the database holds outside the database (docs/security.md, section 5).
 *
 * Each console instance remembers the change counters it has seen, on its own disk, and refuses a database that's
 * behind them. A new instance, or one whose disk was lost, has no memory, and a database put back from an older copy
 * would look current to it. So the console also writes **heads**: signed records of every state key's counter and
 * every audit scope's latest segment. They go to the log, where a log pipeline carries them off the host; to a file,
 * when `CORE_PLATFORM_ANCHOR_FILE` names one, such as on a write-once volume or a mounted bucket; and to the product's
 * own `anchor` function. An instance that starts with an anchor file reads it into its memory first, so it notices a
 * rollback it never saw itself. `core-platform trust verify --anchor <file>` checks a database against heads kept
 * anywhere.
 *
 * A head is signed with the installation's publishing key, so only the console can make one, and anyone holding the
 * root public value can check one. A head holds counters, never a record's contents.
 */
import "server-only";

import { sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { describeError } from "../shared/log-error";
import { canonicalJson } from "./canonical";
import { publishingKeys } from "./keys";
import type { KeyCache } from "./seal";
import { databaseIdentity, seenFile } from "./seen";
import { sign, verify } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export const HEAD_EVENT = "core-platform.head";
/** Counters per record, so a line stays a size a log pipeline takes. */
const CHUNK = 500;

export type Head = {
  event: typeof HEAD_EVENT;
  v: 1;
  /** The installation's id and the database's name. */
  database: string;
  at: string;
  keyVersion: number;
  /** State keys and `audit:<scope>` to their counters: all of them, or those that changed since the last head. */
  counters: Record<string, number>;
  /** After a restore an operator accepted: counters from earlier heads no longer count. */
  accepted?: true;
  signature: string;
};

/** A product's own place for heads, such as object storage with a retention lock. Given one JSON line. */
export type TrustAnchor = (line: string) => Promise<void> | void;

export function anchorFile(env: Record<string, string | undefined> = process.env): string | null {
  return env.CORE_PLATFORM_ANCHOR_FILE ? resolve(env.CORE_PLATFORM_ANCHOR_FILE) : null;
}

/** Every state key's change counter and every audit scope's latest segment, as the database has them now. */
export async function currentHeadCounters(db: CorePlatformDatabase): Promise<Record<string, number>> {
  const { rows } = await db.execute(sql`
    select key, seq::bigint as n from core_platform.authz_versions
    union all
    select 'audit:' || scope, max(number)::bigint from core_platform.audit_segments group by scope`);
  return Object.fromEntries((rows as { key: string; n: string | number }[]).map((row) => [row.key, Number(row.n)]));
}

function signedInput(head: Omit<Head, "signature" | "event">): Buffer {
  return Buffer.from(
    canonicalJson([
      "core-platform/head/v1",
      head.database,
      head.at,
      head.keyVersion,
      head.accepted === true,
      head.counters,
    ]),
  );
}

export function signHead(
  keys: KeyCache,
  database: string,
  counters: Record<string, number>,
  options: { at?: Date; accepted?: boolean } = {},
): Head {
  const body = {
    v: 1 as const,
    database,
    at: (options.at ?? new Date()).toISOString(),
    keyVersion: keys.current.version,
    counters,
    ...(options.accepted ? { accepted: true as const } : {}),
  };
  const signature = sign(null, signedInput(body), publishingKeys(keys.current).privateKey).toString("base64url");
  return { event: HEAD_EVENT, ...body, signature };
}

/** The head a line holds, when the console signed it for this database; otherwise null. */
export function readHead(keys: KeyCache, database: string, line: string): Head | null {
  let head: Head;
  try {
    head = JSON.parse(line) as Head;
  } catch {
    return null;
  }
  if (head?.event !== HEAD_EVENT || head.v !== 1 || head.database !== database) return null;
  if (typeof head.counters !== "object" || head.counters === null || typeof head.signature !== "string") return null;
  const key = keys.version(head.keyVersion);
  if (!key) return null;
  try {
    const { publicKey } = publishingKeys(key);
    return verify(null, signedInput(head), publicKey, Buffer.from(head.signature, "base64url")) ? head : null;
  } catch {
    return null;
  }
}

/**
 * The highest counter each key reached in the heads of a text, one head per line, among those the console signed for
 * this database. Lines of anything else, such as other log lines, are skipped. Heads before an accepted restore are
 * dropped.
 */
export function anchoredCounters(keys: KeyCache, database: string, text: string): Record<string, number> {
  let counters: Record<string, number> = {};
  for (const raw of text.split("\n")) {
    const line = raw.slice(raw.indexOf("{"));
    if (!line.includes(HEAD_EVENT)) continue;
    const head = readHead(keys, database, line);
    if (!head) continue;
    if (head.accepted) counters = {};
    for (const [key, value] of Object.entries(head.counters)) {
      if (Number.isSafeInteger(value) && value > (counters[key] ?? 0)) counters[key] = value;
    }
  }
  return counters;
}

/**
 * Reads anchored heads into this instance's memory of what it has seen, so a database that's behind them is refused
 * like one that's behind what the instance saw itself. Returns how many counters the heads held.
 */
export async function seedFromAnchor(
  db: CorePlatformDatabase,
  keys: KeyCache,
  file: string | null = anchorFile(),
): Promise<number> {
  if (!file || !existsSync(file)) return 0;
  const identity = await databaseIdentity(db);
  const counters = anchoredCounters(keys, identity, readFileSync(file, "utf8"));
  const seen = seenFile();
  for (const [key, value] of Object.entries(counters)) seen.record(keys, identity, key, value);
  seen.flush();
  return Object.keys(counters).length;
}

const published = new WeakMap<object, Record<string, number>>();

/** For tests: write every counter again at the next head, as a new process would. */
export function forgetPublishedHeads(db: object): void {
  published.delete(db);
}

function emit(line: string, anchor: TrustAnchor | undefined, file: string | null, log: (line: string) => void) {
  log(line);
  if (file) {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${line}\n`, { mode: 0o600 });
  }
  return anchor?.(line);
}

/**
 * Writes heads for the counters that changed since this process's last ones (all of them the first time): to the
 * log, the anchor file and the product's anchor. Returns how many counters it wrote.
 */
export async function publishHeads(
  db: CorePlatformDatabase,
  keys: KeyCache,
  options: {
    anchor?: TrustAnchor | undefined;
    file?: string | null | undefined;
    log?: ((line: string) => void) | undefined;
    accepted?: boolean | undefined;
  } = {},
): Promise<number> {
  const identity = await databaseIdentity(db);
  const now = await currentHeadCounters(db);
  const before = options.accepted ? {} : (published.get(db) ?? {});
  const changed = Object.entries(now).filter(([key, value]) => options.accepted === true || value > (before[key] ?? 0));
  const file = options.file ?? anchorFile();
  const log = options.log ?? ((line: string) => console.info(line));
  const accepted = options.accepted === true;
  for (let start = 0; start < changed.length || (accepted && start === 0); start += CHUNK) {
    const head = signHead(keys, identity, Object.fromEntries(changed.slice(start, start + CHUNK)), {
      // Only the first record of an accepted restore drops what came before it.
      accepted: accepted && start === 0,
    });
    await emit(JSON.stringify(head), options.anchor, file, log);
  }
  published.set(db, now);
  return changed.length;
}

/** `publishHeads`, for a timer: a failure is logged and the next run writes what this one didn't. */
export async function publishHeadsQuietly(
  db: CorePlatformDatabase,
  keys: KeyCache,
  options: Parameters<typeof publishHeads>[2] = {},
): Promise<void> {
  try {
    await publishHeads(db, keys, options);
  } catch (error) {
    console.error("[core-platform] trust: couldn't write the heads", describeError(error));
  }
}
