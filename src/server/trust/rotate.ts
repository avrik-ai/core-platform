/**
 * Moving to a new installation key version (docs/security.md). The operator adds the new key to every process's
 * keyring first, keeping the old one, then runs `core-platform trust rotate`: it records the new version, seals every
 * record that verifies again under it, encrypts every policy under it, and signs every statement with it. Records
 * keep verifying under the old version throughout, so nothing stops working while it runs; passwords move at their
 * owners' next sign-in. A record that doesn't verify isn't moved, and is reported: rotating never approves a change
 * made with SQL. Once `trust status` shows nothing left on the old version, the operator removes it from the keyring.
 */
import "server-only";

import { eq, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { policies } from "../../db/schema/access";
import { auditLog } from "../../db/schema/audit";
import { authzVersions } from "../../db/schema/authz";
import { trustKeys } from "../../db/schema/trust";
import { markAudit } from "../audit/authentic";
import { bindingOf, decryptPolicy, encryptPolicy, isEncrypted } from "./cipher";
import { computeDigest, plainDatabase, trustedDatabase } from "./database";
import { checkValue, rootPublicValue } from "./keys";
import { loadRecordedTables } from "./recorded-tables";
import { keyCondition, presentTables, SEALED_TABLES, tableName } from "./registry";
import type { TrustRuntime } from "./runtime";
import { checkSeal, checkStatement, sealRow, signStatement, statementVersion, ZERO_DIGEST } from "./seal";
import { allStateKeys, readTrustState, TrustNotReadyError, type UpgradeLog } from "./upgrade";

type Row = Record<string, unknown>;

const sealVersion = (seal: unknown) => Number(String(seal ?? "").split(".")[1] ?? 0);

export type RotationResult = { version: number; resealed: number; reencrypted: number; skipped: number };

export async function rotateTrust(
  db: CorePlatformDatabase,
  runtime: TrustRuntime,
  options: { log?: UpgradeLog; by?: string } = {},
): Promise<RotationResult> {
  const log = options.log ?? (() => undefined);
  const keys = await runtime.keys();
  const state = await readTrustState(db);
  if (!state.protectedAt)
    throw new TrustNotReadyError("The installation isn't protected yet: run `core-platform trust upgrade` first.");
  const current = keys.current;
  const known = Math.max(0, ...state.keyVersions.map((entry) => entry.version));
  const recorded = state.keyVersions.find((entry) => entry.version === current.version);
  if (recorded && recorded.checkValue !== checkValue(current)) {
    throw new TrustNotReadyError(`Key version ${current.version} isn't the one this installation recorded.`);
  }
  if (!recorded && current.version <= known) {
    throw new TrustNotReadyError(
      `The new key needs a version above ${known}, the highest this installation has used. Nothing was changed.`,
    );
  }
  for (const entry of state.keyVersions) {
    if (!keys.version(entry.version)) {
      throw new TrustNotReadyError(
        `Keep key version ${entry.version} in the keyring until the rotation is done: records still verify with it.`,
      );
    }
  }
  if (!recorded) {
    await db
      .insert(trustKeys)
      .values({ version: current.version, checkValue: checkValue(current), rootPublic: rootPublicValue(current) })
      .onConflictDoNothing();
    log(`recorded key version ${current.version}`);
  }

  // Each state key's records and its statement move together, in one transaction, so a reader sees one version or
  // the other, never records under one and a statement under the other. Only records that verify move.
  let resealed = 0;
  let skipped = 0;
  const plain = plainDatabase(db);
  await loadRecordedTables(plain, keys);
  const present = await presentTables(plain as never);
  const reseal = async (tx: typeof plain, rows: Row[], table: (typeof SEALED_TABLES)[number]) => {
    for (const row of rows) {
      const where = table.primaryKey.map((property) => eq(table.columns[property] as never, row[property]));
      await tx
        .update(table.table as never)
        .set({ seal: sealRow(keys, table, row) } as never)
        .where(where.length === 1 ? where[0] : sql.join(where, sql` and `));
    }
    resealed += rows.length;
  };
  for (const key of await allStateKeys(db)) {
    try {
      await plain.transaction(async (tx) => {
        await tx.execute(sql`select set_config('core_platform.builtin_sync', 'on', true)`);
        const [row] = await tx
          .select({ seq: authzVersions.seq, digest: authzVersions.digest, statement: authzVersions.statement })
          .from(authzVersions)
          .where(eq(authzVersions.key, key))
          .for("update");
        // Rotating approves nothing: the records must add up to the statement they're under now. Records deleted or
        // put back with SQL each have a seal that verifies, but not a statement that does.
        const previous = statementVersion(row?.statement) ?? current.version;
        const before = await computeDigest(tx as never, keys, key, previous, true);
        const agrees = row?.statement
          ? checkStatement(keys, row.statement, key, row.seq, row.digest) === "ok" && row.digest === before
          : before === ZERO_DIGEST;
        if (!agrees) throw new Error("changed");
        for (const table of SEALED_TABLES) {
          const condition = keyCondition(table, key);
          if (!condition || !present.has(tableName(table))) continue;
          const rows = (await tx
            .select()
            .from(table.table as never)
            .where(condition)) as Row[];
          if (rows.some((candidate) => checkSeal(keys, table, candidate) !== "ok")) throw new Error("unverified");
          await reseal(
            tx as never,
            rows.filter((candidate) => sealVersion(candidate.seal) !== current.version),
            table,
          );
        }
        const digest = await computeDigest(tx as never, keys, key, current.version, true);
        const seq = (row?.seq ?? 0) + 1;
        const statement = signStatement(keys, current.version, key, seq, digest);
        await tx
          .insert(authzVersions)
          .values({ key, version: 1, seq, digest, statement })
          .onConflictDoUpdate({ target: authzVersions.key, set: { seq, digest, statement, updatedAt: sql`now()` } });
      });
    } catch {
      skipped++;
      log(
        `${key} has records that don't verify, or that changed since its statement was signed, so it stays on its old version: repair it, then rotate again`,
      );
    }
  }
  // Records in no statement: sessions and verifications.
  for (const table of SEALED_TABLES.filter(
    (candidate) => candidate.scope === "none" && present.has(tableName(candidate)),
  )) {
    const rows = ((await plain.select().from(table.table as never)) as Row[]).filter(
      (row) => sealVersion(row.seal) !== current.version && checkSeal(keys, table, row) === "ok",
    );
    for (let index = 0; index < rows.length; index += 500) {
      await plain.transaction((tx) => reseal(tx as never, rows.slice(index, index + 500), table));
    }
  }
  log(`sealed ${resealed} record(s) with key version ${current.version}`);

  // Policies: decrypted with their version, encrypted with the new one, in platform transactions.
  const sealed = trustedDatabase(db, runtime);
  let reencrypted = 0;
  const stored = (await plain.select().from(policies)).filter(
    (row) => isEncrypted(row.cedarText) && sealVersion(row.cedarText) !== current.version,
  );
  for (let start = 0; start < stored.length; start += 200) {
    await sealed.transaction(async (tx) => {
      await tx.execute(sql`select set_config('core_platform.policy_encryption', 'on', true)`);
      await tx.execute(sql`select set_config('core_platform.builtin_sync', 'on', true)`);
      for (const row of stored.slice(start, start + 200)) {
        const text = decryptPolicy(keys, bindingOf(row), row.cedarText);
        if (text === null) {
          skipped++;
          continue;
        }
        await tx
          .update(policies)
          .set({ cedarText: encryptPolicy(keys, bindingOf(row), text) })
          .where(eq(policies.id, row.id));
        reencrypted++;
      }
    });
  }
  log(`encrypted ${reencrypted} polic${reencrypted === 1 ? "y" : "ies"} with key version ${current.version}`);

  await db.insert(auditLog).values(
    await markAudit(db, {
      kind: "admin_change",
      orgId: null,
      actorType: "system",
      actorLabel: (options.by ?? "core-platform").slice(0, 320),
      action: "platform:trust:key-rotated",
      source: "cli",
      details: { version: current.version, resealed, reencrypted, skipped },
    }),
  );
  return { version: current.version, resealed, reencrypted, skipped };
}

/** How many records each key version still seals, for `trust status`. */
/**
 * How many seals and statements each key version still vouches for: what `minSealVersion` applies to. Passwords,
 * policies and audit segments aren't counted, since they keep their version's key in use without sealing anything.
 */
export async function accessRecordsByVersion(db: CorePlatformDatabase): Promise<Map<number, number>> {
  const counts = new Map<number, number>();
  const plain = plainDatabase(db);
  const add = (rows: unknown[]) => {
    for (const row of rows as { version: string; count: number }[]) {
      const version = Number(row.version);
      counts.set(version, (counts.get(version) ?? 0) + row.count);
    }
  };
  const present = await presentTables(plain as never);
  for (const table of SEALED_TABLES) {
    if (!present.has(tableName(table))) continue;
    add(
      (
        await plain.execute(
          sql`select split_part(seal, '.', 2) as version, count(*)::int as count from ${table.table} where seal is not null group by 1`,
        )
      ).rows,
    );
  }
  add(
    (
      await plain.execute(sql`select split_part(statement, '.', 2) as version, count(*)::int as count
        from ${authzVersions} where statement is not null group by 1`)
    ).rows,
  );
  return counts;
}

export async function sealsByVersion(db: CorePlatformDatabase): Promise<Map<number, number>> {
  const counts = new Map<number, number>();
  const plain = plainDatabase(db);
  const add = (rows: unknown[]) => {
    for (const row of rows as { version: string; count: number }[]) {
      const version = Number(row.version);
      counts.set(version, (counts.get(version) ?? 0) + row.count);
    }
  };
  const present = await presentTables(plain as never);
  for (const table of SEALED_TABLES) {
    if (!present.has(tableName(table))) continue;
    const { rows } = await plain.execute(
      sql`select split_part(seal, '.', 2) as version, count(*)::int as count from ${table.table} where seal is not null group by 1`,
    );
    add(rows);
  }
  // Values keyed with a version too: passwords (until their owners sign in), policies, and the audit log's segments,
  // which keep their version for good, so that version stays in the keyring while they're kept.
  add(
    (
      await plain.execute(sql`select split_part(password, '$', 2) as version, count(*)::int as count
        from core_platform.accounts where password like 'cp2$%' group by 1`)
    ).rows,
  );
  add(
    (
      await plain.execute(sql`select split_part(cedar_text, '.', 2) as version, count(*)::int as count
        from core_platform.policies where cedar_text like 'p1.%' group by 1`)
    ).rows,
  );
  add(
    (
      await plain.execute(sql`select split_part(chain, '.', 2) as version, count(*)::int as count
        from core_platform.audit_segments group by 1`)
    ).rows,
  );
  return counts;
}
