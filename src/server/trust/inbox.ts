/**
 * Collecting what backends report (docs/authz.md, "Backends and the database"): each batch in `audit_inbox` is checked
 * against its backend's sealed public key and against the batch before it, then its decision records or module events
 * are written to the audit log, attributed to the backend, and the batch is deleted.
 *
 * A batch that isn't signed by an active backend, or is replayed, out of order or doesn't follow the one before it,
 * adds nothing and raises a tamper alert. One console instance collects at a time, under an advisory lock.
 */
import "server-only";

import { and, asc, eq, sql } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import { auditInbox, backendIdentities, inboxStreams } from "../../db/schema/trust";
import { type IngestContext, ingestDecisions, ingestEvents } from "../authz/ingest";
import { recordTamper } from "./alerts";
import { plainDatabase } from "./database";
import { verifiedRows } from "./verify";
import { batchLink, FIRST_PREVIOUS, inboxMessage, parseBackendPublic, verifyMessage } from "./wire";

/** How long a missing batch is waited for before the ones after it are taken anyway, with an alert. */
export const GAP_WAIT_MS = 60_000;

const LOCK = sql`select pg_try_advisory_xact_lock(hashtext('core_platform.inbox')) as locked`;

export type CollectResult = { collected: number; refused: number; waiting: number; skipped?: true };

type Batch = typeof auditInbox.$inferSelect;
type Identity = typeof backendIdentities.$inferSelect;

/** One pass over the inbox, at most `limit` batches. */
export async function collectInbox(
  db: CorePlatformDatabase,
  context: IngestContext,
  options: { now?: Date; limit?: number } = {},
): Promise<CollectResult> {
  const now = options.now ?? new Date();
  const plain = plainDatabase(db);
  const result: CollectResult = { collected: 0, refused: 0, waiting: 0 };
  const [pending] = await plain.select({ n: sql<number>`count(*)::int` }).from(auditInbox);
  if (!pending?.n) return result;

  const identityRows = await db.select().from(backendIdentities);
  const verified = new Map((await verifiedRows(db, backendIdentities, identityRows)).map((row) => [row.id, row]));

  // The lock lasts as long as the transaction, so the whole pass runs in it. Audit records are written outside it;
  // a pass cut short collects the same batch again, and its records' ids keep them from counting twice.
  const ran = await plain.transaction(async (tx) => {
    const [lock] = (await tx.execute(LOCK)).rows as { locked: boolean }[];
    if (!lock?.locked) return false;
    const batches = await tx
      .select()
      .from(auditInbox)
      .orderBy(asc(auditInbox.backendId), asc(auditInbox.stream), asc(auditInbox.batch))
      .limit(options.limit ?? 200);
    const remove = (batch: Batch) =>
      tx
        .delete(auditInbox)
        .where(
          and(
            eq(auditInbox.backendId, batch.backendId),
            eq(auditInbox.stream, batch.stream),
            eq(auditInbox.batch, batch.batch),
          ),
        );
    const progress = new Map<string, { batch: number; link: string }>();
    for (const row of await tx.select().from(inboxStreams)) {
      progress.set(`${row.backendId}/${row.stream}`, { batch: row.lastBatch, link: row.lastLink });
    }
    for (const batch of batches) {
      const identity = verified.get(batch.backendId);
      const streamKey = `${batch.backendId}/${batch.stream}`;
      const state = progress.get(streamKey) ?? { batch: 0, link: FIRST_PREVIOUS };
      const outcome = check(batch, identity, state, now);
      if (outcome === "wait") {
        result.waiting++;
        continue;
      }
      if (outcome !== "ok" && outcome !== "gap") {
        alert(db, batch, outcome);
        result.refused++;
        await remove(batch);
        continue;
      }
      if (outcome === "gap") alert(db, batch, outcome);
      const id = identity as Identity;
      let records: unknown;
      try {
        records = JSON.parse(batch.payload);
      } catch {
        records = null;
      }
      const ingested =
        batch.kind === "events"
          ? await ingestEvents(context, records, id.name)
          : await ingestDecisions(context, records, id.name);
      if (!ingested.ok) {
        // Signed by the backend, so it isn't tampering, but the records don't pass the rules every record must.
        console.error(
          JSON.stringify({
            event: "core-platform.inbox-refused",
            backend: id.name,
            batch: batch.batch,
            problems: ingested.problems.slice(0, 20),
          }),
        );
        result.refused++;
      } else result.collected++;
      const link = batchLink(batch.signature);
      progress.set(streamKey, { batch: batch.batch, link });
      const row = {
        backendId: batch.backendId,
        stream: batch.stream,
        lastBatch: batch.batch,
        lastLink: link,
        lastAt: now,
      };
      await tx
        .insert(inboxStreams)
        .values(row)
        .onConflictDoUpdate({ target: [inboxStreams.backendId, inboxStreams.stream], set: row });
      await tx.update(backendIdentities).set({ lastBatchAt: now }).where(eq(backendIdentities.id, batch.backendId));
      await remove(batch);
    }
    // A stream's progress is kept a week after its last batch: long enough for any retry.
    await tx.delete(inboxStreams).where(sql`${inboxStreams.lastAt} < ${new Date(now.getTime() - 7 * 86_400_000)}`);
    return true;
  });
  return ran ? result : { ...result, skipped: true };
}

type Outcome =
  | "ok"
  | "wait"
  | "unknown-backend"
  | "revoked-backend"
  | "replayed"
  | "broken-chain"
  | "bad-signature"
  | "gap";

function check(
  batch: Batch,
  identity: Identity | undefined,
  state: { batch: number; link: string },
  now: Date,
): Outcome {
  if (!identity) return "unknown-backend";
  if (identity.revokedAt) return "revoked-backend";
  const publicKey = parseBackendPublic(identity.publicKey);
  if (!publicKey) return "unknown-backend";
  const signed = inboxMessage(identity.id, batch.stream, batch.batch, batch.kind, batch.previous, batch.payload);
  if (!verifyMessage(publicKey, signed, batch.signature)) return "bad-signature";
  if (batch.batch <= state.batch) return "replayed";
  if (batch.batch === state.batch + 1) return batch.previous === state.link ? "ok" : "broken-chain";
  // A gap: wait a minute for the missing batch, then take this one and say so.
  return now.getTime() - batch.receivedAt.getTime() < GAP_WAIT_MS ? "wait" : "gap";
}

function alert(db: CorePlatformDatabase, batch: Batch, outcome: Outcome) {
  recordTamper(db, {
    check: `inbox-${outcome}`,
    table: "audit_inbox",
    stateKey: "install",
    recordId: batch.backendId,
  });
}
