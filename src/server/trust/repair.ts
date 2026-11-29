/**
 * The operator's two ways back after a check fails (docs/security.md). Both need the installation key and run only
 * from the CLI, never from the console or the API.
 *
 * - `repairState` accepts a state key's records as they are now: it seals the ones that don't verify and signs the
 *   key's statement again. Run it once the records are right, after removing or fixing what someone changed.
 * - `acceptRestore` accepts a database put back from an older copy: this instance forgets the counters it had seen.
 */
import "server-only";

import { eq, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import { authzVersions } from "../../db/schema/authz";
import { markAudit } from "../audit/authentic";
import { TAMPER_RESOLVED } from "./alerts";
import { publishHeads } from "./anchor";
import { plainDatabase } from "./database";
import { loadRecordedTables } from "./recorded-tables";
import { keyCondition, presentTables, SEALED_TABLES, tableName } from "./registry";
import { checkSeal, type KeyCache, sealRow } from "./seal";
import { databaseIdentity, seenFile } from "./seen";
import { loadVerifiedState, type VerifiedState } from "./state";
import { allStateKeys, signState } from "./upgrade";

type Row = Record<string, unknown>;

const orgOf = (key: string) => (key.startsWith("org:") ? key.slice(4) : null);

/** What a repair would accept: the key's failures and why it's locked. Changes nothing. */
export async function inspectState(db: CorePlatformDatabase, keys: KeyCache, key: string): Promise<VerifiedState> {
  return loadVerifiedState(db, keys, key, { report: false });
}

/**
 * `accept` seals the records that fail as they are now; `remove` deletes them. Removing is right for a record someone
 * added; accepting, for one an operator has checked. An org's own record can only be accepted.
 */
export type RepairMode = "accept" | "remove";

export async function repairState(
  db: CorePlatformDatabase,
  keys: KeyCache,
  key: string,
  by: string,
  mode: RepairMode,
): Promise<{ resealed: number; removed: number }> {
  let resealed = 0;
  let removed = 0;
  await plainDatabase(db).transaction(async (tx) => {
    // The operator, with the key: the sealing triggers stand aside, and built-in rows take their seals.
    await tx.execute(sql`select set_config('core_platform.trust_bypass', 'on', true)`);
    await tx.execute(sql`select set_config('core_platform.builtin_sync', 'on', true)`);
    await loadRecordedTables(tx, keys);
    const present = await presentTables(tx as never);
    for (const table of SEALED_TABLES) {
      const condition = keyCondition(table, key);
      if (!condition || !present.has(tableName(table))) continue;
      const rows = (await tx
        .select()
        .from(table.table as never)
        .where(condition)) as Row[];
      for (const row of rows) {
        if (checkSeal(keys, table, row) === "ok") continue;
        const where = table.primaryKey.map((property) => eq(table.columns[property] as never, row[property]));
        const condition = where.length === 1 ? where[0] : sql.join(where, sql` and `);
        if (mode === "remove" && table.name !== "orgs") {
          await tx.delete(table.table as never).where(condition);
          removed++;
        } else {
          await tx
            .update(table.table as never)
            .set({ seal: sealRow(keys, table, row) } as never)
            .where(condition);
          resealed++;
        }
      }
    }
  });
  await signState(db, keys, key);
  const [state] = await db.select({ seq: authzVersions.seq }).from(authzVersions).where(eq(authzVersions.key, key));
  // Only the repaired key's counter is accepted. Every other key keeps what this instance has seen, so repairing one
  // doesn't also accept another that was put back from an older copy: that takes `accept-restore`.
  const identity = await databaseIdentity(db);
  const seen = seenFile();
  seen.replace(keys, identity, {
    ...Object.fromEntries(seen.keysOf(keys, identity).map((other) => [other, seen.get(keys, identity, other)])),
    [key]: state?.seq ?? 0,
  });
  const details = { by, stateKey: key, mode, resealed, removed };
  await db.insert(auditLog).values(
    await markAudit(db, [
      {
        kind: "admin_change",
        orgId: orgOf(key),
        actorType: "system",
        actorLabel: by.slice(0, 320),
        action: "platform:trust:repaired",
        source: "cli",
        details,
      },
      {
        kind: "admin_change",
        orgId: orgOf(key),
        actorType: "system",
        actorLabel: by.slice(0, 320),
        action: TAMPER_RESOLVED,
        source: "cli",
        details: { by: "repair", stateKey: key },
      },
    ]),
  );
  return { resealed, removed };
}

async function currentCounters(db: CorePlatformDatabase): Promise<Record<string, number>> {
  const rows = await db.select({ key: authzVersions.key, seq: authzVersions.seq }).from(authzVersions);
  return Object.fromEntries(rows.map((row) => [row.key, Number(row.seq)]));
}

/** The keys whose counters are lower than this instance has seen, with both counters. */
export async function behindKeys(db: CorePlatformDatabase, keys: KeyCache) {
  const identity = await databaseIdentity(db);
  const counters = await currentCounters(db);
  const behind: { key: string; database: number; seen: number }[] = [];
  for (const key of await allStateKeys(db)) {
    const seen = seenFile().get(keys, identity, key);
    const database = counters[key] ?? 0;
    if (database < seen) behind.push({ key, database, seen });
  }
  return behind;
}

export async function acceptRestore(db: CorePlatformDatabase, keys: KeyCache, by: string): Promise<number> {
  const behind = await behindKeys(db, keys);
  seenFile().replace(keys, await databaseIdentity(db), await currentCounters(db));
  await db.insert(auditLog).values(
    await markAudit(db, {
      kind: "admin_change",
      orgId: null,
      actorType: "system",
      actorLabel: by.slice(0, 320),
      action: "platform:trust:restore-accepted",
      source: "cli",
      details: { by, keys: behind.map((entry) => entry.key) },
    }),
  );
  // Anchored heads from before the restore no longer count, here or for an instance that reads them later.
  await publishHeads(db, keys, { accepted: true });
  return behind.length;
}
