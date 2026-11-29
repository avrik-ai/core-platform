/**
 * The audit inbox: signed batches from a registered backend reach the audit log, attributed to it; a forged,
 * revoked, replayed or unlinked batch adds nothing and raises an alert.
 */
import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import type { CorePlatformDatabase } from "../../../src/db/migrate.ts";
import { forgetRecentTamper } from "../../../src/server/trust/alerts.ts";
import { addBackend, revokeBackend } from "../../../src/server/trust/backends.ts";
import { collectInbox, GAP_WAIT_MS } from "../../../src/server/trust/inbox.ts";
import {
  batchLink,
  ed25519Private,
  FIRST_PREVIOUS,
  inboxMessage,
  parseBackendKey,
  signMessage,
} from "../../../src/server/trust/wire.ts";
import { createTestAuthz, internals, worlds } from "../authz/helpers.ts";
import { migratedDatabase, testTrust } from "../helpers.ts";
import { randomBytes } from "node:crypto";

describe("the audit inbox", () => {
  const database = migratedDatabase();
  const { world } = worlds(database);

  async function setup() {
    forgetRecentTamper();
    const { authz } = createTestAuthz(database());
    const keys = await testTrust.keys();
    const db = database().db as unknown as CorePlatformDatabase;
    const added = await addBackend(db, keys, { name: `orders-${newId().slice(-6)}`, by: "test" });
    const value = (name: string) =>
      (added.environment.find((line) => line.startsWith(`${name}=`)) ?? "").slice(name.length + 1);
    const key = parseBackendKey(value("CORE_PLATFORM_BACKEND_KEY"));
    if (!key) throw new Error("no backend key");
    const { org, user } = await world();
    const context = internals(authz);
    let previous = FIRST_PREVIOUS;
    const stream = newId();
    const decision = () => ({
      id: newId(),
      org: org.id,
      at: new Date().toISOString(),
      principal: { type: "user", id: user.id },
      action: "demo:project:read",
      resource: { type: "demo::Project", id: "p1" },
      decision: "allow",
      policies: [],
    });
    async function send(
      batch: number,
      options: { previous?: string; signWith?: typeof key; records?: unknown[] } = {},
    ) {
      const records = options.records ?? [decision()];
      const payload = JSON.stringify(records);
      const link = options.previous ?? previous;
      const signature = signMessage(
        options.signWith ?? (key as NonNullable<typeof key>),
        inboxMessage(added.id, stream, batch, "decisions", link, payload),
      );
      await database().query(
        `insert into core_platform.audit_inbox (backend_id, stream, batch, kind, payload, previous, signature)
         values ($1, $2, $3, 'decisions', $4, $5, $6)`,
        [added.id, stream, batch, payload, link, signature],
      );
      if (!options.previous && !options.signWith) previous = batchLink(signature);
      return records as { id: string }[];
    }
    const collect = (now?: Date) => collectInbox(db, context, now ? { now } : {});
    const recorded = async (ids: string[]) =>
      (
        await database().query<{ id: string; source: string }>(
          "select id, source from core_platform.audit_log where id = any($1::uuid[])",
          [ids],
        )
      ).map((row) => row.source);
    const alerts = async (check: string) =>
      database().query(
        "select 1 from core_platform.audit_log where action = 'platform:trust:tamper-detected' and details->>'check' = $1 and resource_id = $2",
        [check, added.id],
      );
    return { added, db, send, collect, recorded, alerts };
  }

  it("writes a registered backend's signed batches to the audit log, in order", async () => {
    const { added, send, collect, recorded } = await setup();
    const first = await send(1);
    const second = await send(2);
    expect(await collect()).toMatchObject({ collected: 2, refused: 0 });
    expect(await recorded([...first, ...second].map((record) => record.id))).toEqual([added.name, added.name]);
    const [left] = await database().query<{ n: number }>("select count(*)::int as n from core_platform.audit_inbox");
    expect(left?.n).toBe(0);
  });

  it("refuses a forged, replayed or unlinked batch, and a revoked backend's", async () => {
    const { added, db, send, collect, recorded, alerts } = await setup();
    await send(1);
    await collect();

    const forged = await send(2, { signWith: ed25519Private(randomBytes(32)) });
    expect(await collect()).toMatchObject({ collected: 0, refused: 1 });
    expect(await recorded(forged.map((record) => record.id))).toEqual([]);
    await expect.poll(() => alerts("inbox-bad-signature")).not.toEqual([]);

    const replayed = await send(1, { previous: FIRST_PREVIOUS });
    await collect();
    expect(await recorded(replayed.map((record) => record.id))).toEqual([]);
    await expect.poll(() => alerts("inbox-replayed")).not.toEqual([]);

    const unlinked = await send(2, { previous: "f".repeat(64) });
    await collect();
    expect(await recorded(unlinked.map((record) => record.id))).toEqual([]);
    await expect.poll(() => alerts("inbox-broken-chain")).not.toEqual([]);

    await revokeBackend(db, { name: added.name, by: "test" });
    const late = await send(2);
    await collect();
    expect(await recorded(late.map((record) => record.id))).toEqual([]);
    await expect.poll(() => alerts("inbox-revoked-backend")).not.toEqual([]);
  });

  it("waits a minute for a missing batch, then takes the next one and says so", async () => {
    const { send, collect, recorded, alerts } = await setup();
    await send(1);
    await collect();
    const skipped = await send(3, { previous: "a".repeat(64) });
    expect(await collect()).toMatchObject({ waiting: 1 });
    expect(await collect(new Date(Date.now() + GAP_WAIT_MS + 1_000))).toMatchObject({ collected: 1 });
    expect(await recorded(skipped.map((record) => record.id))).toHaveLength(1);
    await expect.poll(() => alerts("inbox-gap")).not.toEqual([]);
  });

  it("refuses a signed batch whose records break the rules, and keeps the chain", async () => {
    const { send, collect } = await setup();
    await send(1, { records: [{ id: "not-a-record" }] });
    expect(await collect()).toMatchObject({ collected: 0, refused: 1 });
    await send(2);
    expect(await collect()).toMatchObject({ collected: 1 });
  });
});
