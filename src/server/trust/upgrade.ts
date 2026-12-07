/**
 * Bringing an installation under protection, and the checks a console makes before it starts.
 *
 * `upgradeTrust` records the key, seals every row, and signs every state key's statement, then marks the installation
 * protected. Each step records its progress in `trust_meta.upgrade_progress`, so an interrupted upgrade picks up where
 * it stopped. Once the installation is protected it seals nothing new: a row that doesn't verify then is reported, not
 * approved, because approving it would accept a change someone made with SQL.
 */
import "server-only";

import { asc, eq, gt, isNotNull, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { policies } from "../../db/schema/access";
import { authzVersions } from "../../db/schema/authz";
import { orgs } from "../../db/schema/identity";
import { trustKeys, trustMeta } from "../../db/schema/trust";
import { sealAuditLog } from "../audit/segments";
import { canonicalColumnValue } from "./canonical";
import { bindingOf, encryptPolicy, isEncrypted } from "./cipher";
import { computeDigest, trustedDatabase } from "./database";
import {
  ExtensionTablesError,
  extensionTableStatus,
  extensionTablesProblem,
  sealCommand,
  sealPendingTables,
} from "./extension-tables";
import { checkValue, KeyUnavailableError, rootPublicValue } from "./keys";
import { loadRecordedTables } from "./recorded-tables";
import { joinedLater, presentTables, SEALED_TABLES, type SealedTable, tableName } from "./registry";
import type { TrustRuntime } from "./runtime";
import {
  checkSeal,
  checkStatement,
  type KeyCache,
  type SealCheck,
  sealRow,
  signStatement,
  statementVersion,
} from "./seal";
import { databaseIdentity, seenFile, stateFolderProblem } from "./seen";

type Row = Record<string, unknown>;
export type UpgradeLog = (line: string) => void;

export const PASSWORD_DEADLINE_DAYS = 90;

export class TrustNotReadyError extends Error {
  override name = "TrustNotReadyError";
}

export type TrustState = {
  protectedAt: Date | null;
  passwordDeadline: Date | null;
  progress: Record<string, unknown>;
  keyVersions: { version: number; checkValue: string; rootPublic: string; retiredAt: Date | null }[];
};

export async function readTrustState(db: CorePlatformDatabase): Promise<TrustState> {
  const [meta] = await db.select().from(trustMeta);
  const versions = await db.select().from(trustKeys).orderBy(asc(trustKeys.version));
  return {
    protectedAt: meta?.protectedAt ?? null,
    passwordDeadline: meta?.passwordDeadline ?? null,
    progress: meta?.upgradeProgress ?? {},
    keyVersions: versions,
  };
}

/** Why the configured keys aren't this installation's, or null when at least one of them is and none conflicts. */
export function keyMismatch(keys: KeyCache, state: TrustState): string | null {
  if (state.keyVersions.length === 0) return null;
  for (const key of keys.keyring) {
    const recorded = state.keyVersions.find((entry) => entry.version === key.version);
    if (recorded && recorded.checkValue !== checkValue(key)) {
      return `This key doesn't match this installation (key version ${key.version}).`;
    }
  }
  const known = keys.keyring.some((key) => state.keyVersions.some((entry) => entry.version === key.version));
  return known
    ? null
    : `None of the configured keys is this installation's (it has key versions ${state.keyVersions.map((entry) => entry.version).join(", ")}).`;
}

/**
 * The console's check before it starts: the key loads, it's this installation's, and the installation is
 * protected. Outside production an unprotected installation is upgraded here, so development needs no step.
 */
export async function assertTrustReady(
  db: CorePlatformDatabase,
  runtime: TrustRuntime,
  options: { production?: boolean; log?: UpgradeLog } = {},
): Promise<void> {
  const production = options.production ?? process.env.NODE_ENV === "production";
  let keys: KeyCache;
  try {
    keys = await runtime.keys();
  } catch (error) {
    if (error instanceof KeyUnavailableError) throw new TrustNotReadyError(`[core-platform] ${error.message}`);
    throw error;
  }
  const state = await readTrustState(db);
  const mismatch = keyMismatch(keys, state);
  if (mismatch) throw new TrustNotReadyError(`[core-platform] ${mismatch} Nothing was changed.`);
  if (state.protectedAt) {
    // What this instance has seen is how it notices a database put back from an older copy (docs/security.md,
    // section 5). In production it must be able to keep that, on a disk that outlasts the process.
    const problem = production ? stateFolderProblem() : null;
    if (problem) {
      throw new TrustNotReadyError(
        `[core-platform] ${problem} Mount a writable folder that outlasts restarts and name it in CORE_PLATFORM_STATE_DIR.`,
      );
    }
    await markSeenProtected(db, keys);
    // In production, an extension's tables join the seal through its migrate command, never as a side effect of
    // starting. The platform's own tables that joined later do as a console starts only while they hold no records,
    // which accepts nothing; with records, through `core-platform trust upgrade`.
    const tables = await extensionTableStatus(db, keys);
    const tablesProblem = extensionTablesProblem(tables);
    if (tablesProblem) throw new TrustNotReadyError(`[core-platform] ${tablesProblem}`);
    const extensions = tables.pending.filter((table) => !joinedLater(table.name));
    if (production && extensions.length > 0) {
      throw new TrustNotReadyError(`[core-platform] ${sealCommand(extensions)} Then start the console again.`);
    }
    if (tables.pending.length > 0) {
      const log = options.log ?? ((line: string) => console.info(`[core-platform] trust: ${line}`));
      try {
        await sealPendingTables(db, runtime, log, { onlyEmpty: production });
      } catch (error) {
        if (!(error instanceof ExtensionTablesError)) throw error;
        throw new TrustNotReadyError(
          `[core-platform] ${error.message.replace(/ Nothing was changed\.$/, "")} Then start the console again.`,
        );
      }
    }
    return;
  }
  if (production) {
    if (state.keyVersions.length > 0 || (await seenProtected(db, keys))) {
      // Not "run the upgrade once": the operator should look before anything is restored.
      throw new TrustNotReadyError(
        "[core-platform] This installation was protected, and its record of that is missing, which core-platform never does. Run `core-platform trust verify` to see what changed. `core-platform trust upgrade` restores the record only when nothing did.",
      );
    }
    throw new TrustNotReadyError(
      "[core-platform] This installation isn't protected yet. Run `core-platform trust upgrade` once, then start the console again.",
    );
  }
  // Development only: a development database's records are sealed as they are, unless it was protected before.
  await upgradeTrust(db, runtime, {
    log: options.log ?? ((line) => console.info(`[core-platform] trust: ${line}`)),
    acceptChanges: true,
  });
}

/** Seals the declared extension tables that aren't under seal yet, with a refusal as the operator's message. */
async function bringUnderSeal(db: CorePlatformDatabase, runtime: TrustRuntime, log: UpgradeLog): Promise<number> {
  try {
    return (await sealPendingTables(db, runtime, log)).sealed;
  } catch (error) {
    if (error instanceof ExtensionTablesError) throw new TrustNotReadyError(error.message);
    throw error;
  }
}

async function setProgress(db: CorePlatformDatabase, step: string, value: unknown) {
  await db
    .update(trustMeta)
    .set({ upgradeProgress: sql`${trustMeta.upgradeProgress} || ${JSON.stringify({ [step]: value })}::jsonb` })
    .where(eq(trustMeta.id, true));
}

/** Seals one table's rows that have no valid seal yet, in batches. Returns how many it sealed. */
async function sealTable(
  db: CorePlatformDatabase,
  keys: KeyCache,
  table: SealedTable,
  log: UpgradeLog,
): Promise<number> {
  const order = table.primaryKey.map((property) => table.columns[property] as never);
  let sealed = 0;
  let after: Row | undefined;
  for (;;) {
    const single = table.primaryKey.length === 1;
    const first = table.primaryKey[0] as string;
    const rows = (await db
      .select()
      .from(table.table as never)
      .where(single && after ? gt(table.columns[first] as never, after[first] as never) : undefined)
      .orderBy(...order.map((column) => asc(column)))
      .limit(single ? 1000 : 100_000)) as Row[];
    if (rows.length === 0) break;
    const stale = rows.filter((row) => checkSeal(keys, table, row) !== "ok");
    if (stale.length) {
      await db.transaction(async (tx) => {
        // Built-in rows may change only during the built-in sync; a seal changes nothing else.
        await tx.execute(sql`select set_config('core_platform.builtin_sync', 'on', true)`);
        for (const row of stale) {
          const conditions = table.primaryKey.map((property) => eq(table.columns[property] as never, row[property]));
          await tx
            .update(table.table as never)
            .set({ seal: sealRow(keys, table, row) } as never)
            .where(conditions.length === 1 ? conditions[0] : sql.join(conditions, sql` and `));
        }
      });
      sealed += stale.length;
    }
    if (!single || rows.length < 1000) break;
    after = rows.at(-1);
  }
  if (sealed) log(`sealed ${sealed} ${table.name} record(s)`);
  return sealed;
}

/** Every state key that can have rows. */
export async function allStateKeys(db: CorePlatformDatabase): Promise<string[]> {
  const orgRows = await db.select({ id: orgs.id }).from(orgs);
  const groups = Array.from({ length: 256 }, (_, index) => `cred:${index.toString(16).padStart(2, "0")}`);
  return ["builtins", "install", ...orgRows.map((row) => `org:${row.id}`), ...groups, ...(await keyedStateKeys(db))];
}

/**
 * The keys of `keyed` tables: one for each value their rows hold, and each one signed before, whose rows may all be
 * gone since.
 */
async function keyedStateKeys(db: CorePlatformDatabase): Promise<string[]> {
  const found = new Set<string>();
  const present = await presentTables(db as never);
  for (const table of SEALED_TABLES) {
    if (table.scope !== "keyed" || !table.stateKey || !present.has(tableName(table))) continue;
    const { prefix, property } = table.stateKey;
    const column = table.columns[property] as never;
    const rows = await db
      .selectDistinct({ value: column })
      .from(table.table as never)
      .where(isNotNull(column));
    for (const row of rows as { value: unknown }[]) found.add(`${prefix}:${String(row.value)}`);
  }
  const signed = await db.select({ key: authzVersions.key }).from(authzVersions);
  for (const { key } of signed) {
    const kind = key.includes(":") ? key.slice(0, key.indexOf(":")) : key;
    if (!["builtins", "install", "org", "cred"].includes(kind)) found.add(key);
  }
  return [...found].sort();
}

/** Signs a state key's statement from the rows under it. */
export async function signState(db: CorePlatformDatabase, keys: KeyCache, key: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [state] = await tx
      .select({ seq: authzVersions.seq })
      .from(authzVersions)
      .where(eq(authzVersions.key, key))
      .for("update");
    const version = keys.current.version;
    const digest = await computeDigest(tx as never, keys, key, version, true);
    const seq = (state?.seq ?? 0) + 1;
    const statement = signStatement(keys, version, key, seq, digest);
    await tx
      .insert(authzVersions)
      .values({ key, version: 1, seq, digest, statement })
      .onConflictDoUpdate({
        target: authzVersions.key,
        set: { seq, digest, statement, updatedAt: sql`now()` },
      });
  });
}

/**
 * Encrypts policy text stored in the clear, in platform transactions, so each policy's old values are checked against
 * its seal first: one changed with SQL is refused, not encrypted and approved. Safe to run again.
 */
export async function encryptStoredPolicies(db: CorePlatformDatabase, runtime: TrustRuntime, log: UpgradeLog) {
  const sealed = trustedDatabase(db, runtime);
  const keys = await runtime.keys();
  const plain = (await db.select().from(policies)).filter((row) => !isEncrypted(row.cedarText));
  for (let start = 0; start < plain.length; start += 200) {
    await sealed.transaction(async (tx) => {
      await tx.execute(sql`select set_config('core_platform.policy_encryption', 'on', true)`);
      await tx.execute(sql`select set_config('core_platform.builtin_sync', 'on', true)`);
      for (const row of plain.slice(start, start + 200)) {
        await tx
          .update(policies)
          .set({ cedarText: encryptPolicy(keys, bindingOf(row), row.cedarText) })
          .where(eq(policies.id, row.id));
      }
    });
  }
  if (plain.length) log(`encrypted ${plain.length} polic${plain.length === 1 ? "y" : "ies"}`);
  return plain.length;
}

export async function upgradeTrust(
  db: CorePlatformDatabase,
  runtime: TrustRuntime,
  options: { log?: UpgradeLog; now?: Date; acceptChanges?: boolean } = {},
): Promise<{ alreadyProtected: boolean; sealed: number }> {
  const log = options.log ?? (() => undefined);
  const keys = await runtime.keys();
  const state = await readTrustState(db);
  const mismatch = keyMismatch(keys, state);
  if (mismatch) throw new TrustNotReadyError(`${mismatch} Nothing was changed.`);
  if (state.protectedAt) {
    // Steps added after the installation was protected, each safe to run on verified records.
    await encryptStoredPolicies(db, runtime, log);
    return { alreadyProtected: true, sealed: await bringUnderSeal(db, runtime, log) };
  }

  // Key versions are recorded only when an upgrade finishes, so recorded versions with no protection mean someone
  // cleared it. Records that changed since their statements were signed are never sealed as they are then; before
  // protection, only when the operator says so.
  const changed = await changedSinceSigned(db, keys);
  if (state.keyVersions.length > 0 || (await seenProtected(db, keys))) {
    // Everything was sealed and signed when it was protected, so a record with no seal or a state key with no
    // statement is a change too: sealing or signing it here would approve whatever was put there with SQL.
    changed.push(...(await unsealedSinceProtected(db, keys)));
    if (changed.length > 0) {
      throw new TrustNotReadyError(
        `This installation was protected, and its record of that was removed. Records under ${changed.slice(0, 5).join(", ")}${changed.length > 5 ? ` and ${changed.length - 5} more` : ""} changed outside core-platform since. Run \`core-platform trust verify\` and \`core-platform trust repair\` first. Nothing was changed.`,
      );
    }
    log("the installation was protected before; nothing changed since, so its protection is restored");
  } else if (changed.length > 0 && !options.acceptChanges) {
    throw new TrustNotReadyError(
      `Records under ${changed.slice(0, 5).join(", ")}${changed.length > 5 ? ` and ${changed.length - 5} more` : ""} changed outside core-platform since the platform last wrote them. Check them, then run \`core-platform trust upgrade --accept-changes\` to seal them as they are. Nothing was changed.`,
    );
  } else if (changed.length > 0) {
    log(`sealing records under ${changed.length} state key(s) that changed outside core-platform, as asked`);
  }

  await db.insert(trustMeta).values({ id: true }).onConflictDoNothing();

  // Extension tables are recorded as sealed first, so the records are sealed and signed with everything else.
  await bringUnderSeal(db, runtime, log);
  const present = await presentTables(db as never);
  let sealed = 0;
  for (const table of SEALED_TABLES) {
    if (present.has(tableName(table))) sealed += await sealTable(db, keys, table, log);
  }
  await setProgress(db, "sealed", true);
  await encryptStoredPolicies(db, runtime, log);
  await setProgress(db, "policies", true);
  // The audit records written so far, chained and marked as from before protection.
  const chained = await sealAuditLog(db, keys, { marginMs: 0, preProtection: true });
  if (chained) log(`chained ${chained} audit record(s) from before protection`);
  await setProgress(db, "audit", true);

  const stateKeys = await allStateKeys(db);
  for (const key of stateKeys) await signState(db, keys, key);
  log(`signed ${stateKeys.length} state statement(s)`);
  await setProgress(db, "statements", true);

  const now = options.now ?? new Date();
  await db.transaction(async (tx) => {
    for (const key of keys.keyring) {
      await tx
        .insert(trustKeys)
        .values({ version: key.version, checkValue: checkValue(key), rootPublic: rootPublicValue(key) })
        .onConflictDoNothing();
    }
    await tx
      .update(trustMeta)
      .set({ protectedAt: now, passwordDeadline: new Date(now.getTime() + PASSWORD_DEADLINE_DAYS * 86_400_000) })
      .where(eq(trustMeta.id, true));
  });
  await markSeenProtected(db, keys);
  log(`recorded key version(s) ${keys.keyring.map((key) => key.version).join(", ")}`);
  log("the installation is protected");
  return { alreadyProtected: false, sealed };
}

/**
 * State keys whose records changed since their statement was signed: the statement doesn't verify, or the records
 * that verify don't add up to it, or a record sealed by the platform doesn't verify any more. Records with no seal
 * yet, from before protection, don't count.
 */
export async function changedSinceSigned(db: CorePlatformDatabase, keys: KeyCache): Promise<string[]> {
  const rows = await db
    .select({
      key: authzVersions.key,
      seq: authzVersions.seq,
      digest: authzVersions.digest,
      statement: authzVersions.statement,
    })
    .from(authzVersions)
    .where(isNotNull(authzVersions.statement));
  const changed: string[] = [];
  for (const row of rows) {
    if (checkStatement(keys, row.statement, row.key, row.seq, row.digest) !== "ok") {
      changed.push(row.key);
      continue;
    }
    const failures: { table: string; primaryKey: unknown[]; check: SealCheck }[] = [];
    const version = statementVersion(row.statement) ?? keys.current.version;
    const digest = await computeDigest(db, keys, row.key, version, false, failures);
    if (digest !== row.digest || failures.some((failure) => failure.check !== "missing")) changed.push(row.key);
  }
  return changed;
}

/** Not a state key: this instance's own note that it has seen the installation protected. */
const PROTECTED_MARK = "#protected";

/**
 * Notes, in this instance's own record outside the database (seen.ts), that the installation is protected: when an
 * upgrade finishes, and whenever a console starts against a protected installation.
 */
export async function markSeenProtected(db: CorePlatformDatabase, keys: KeyCache): Promise<void> {
  const seen = seenFile();
  seen.record(keys, await databaseIdentity(db as never), PROTECTED_MARK, 1);
  seen.flush();
}

/**
 * Whether this instance has seen this installation protected. Someone with owner access to the database can remove
 * every trace of protection there, key versions included, but not this note. It is kept by the installation's id and
 * the database's name, so a new database under an old name, as a reinstall or a test run makes, isn't mistaken for it.
 */
export async function seenProtected(db: CorePlatformDatabase, keys: KeyCache): Promise<boolean> {
  return seenFile().get(keys, await databaseIdentity(db as never), PROTECTED_MARK) > 0;
}

/**
 * What a protected installation never has: records with no valid seal, by table, and state keys with no statement.
 * For an installation whose record of protection was removed, where the upgrade would otherwise seal and sign them.
 */
export async function unsealedSinceProtected(db: CorePlatformDatabase, keys: KeyCache): Promise<string[]> {
  const found: string[] = [];
  const unsealed = new Map<string, number>();
  for (const row of await unverifiedRows(db, keys)) unsealed.set(row.table, (unsealed.get(row.table) ?? 0) + 1);
  for (const [table, rows] of unsealed)
    found.push(`${table} (${rows} record${rows === 1 ? "" : "s"} without a valid seal)`);
  const signed = new Set(
    (await db.select({ key: authzVersions.key }).from(authzVersions).where(isNotNull(authzVersions.statement))).map(
      (row) => row.key,
    ),
  );
  for (const key of await allStateKeys(db)) if (!signed.has(key)) found.push(`${key} (no statement)`);
  return found;
}

/** Rows that don't verify, for `trust verify` and `trust status`. */
export async function unverifiedRows(
  db: CorePlatformDatabase,
  keys: KeyCache,
  tables: SealedTable[] = SEALED_TABLES,
): Promise<{ table: string; primaryKey: unknown[]; check: string }[]> {
  const failures: { table: string; primaryKey: unknown[]; check: string }[] = [];
  await loadRecordedTables(db, keys);
  const present = await presentTables(db as never);
  for (const table of tables) {
    if (!present.has(tableName(table))) continue;
    const rows = (await db.select().from(table.table as never)) as Row[];
    for (const row of rows) {
      const check = checkSeal(keys, table, row);
      if (check !== "ok") {
        failures.push({
          table: table.name,
          primaryKey: table.primaryKey.map((property) =>
            canonicalColumnValue(table.columns[property] as never, row[property]),
          ),
          check,
        });
      }
    }
  }
  return failures;
}
