/**
 * The platform's mark on audit records: what it writes verifies as written, whatever the values; the chain takes only
 * records it wrote; a record added with SQL is left out, reported, and can't clear a tamper notice or excuse a
 * removal.
 */
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { auditLog } from "../../../src/db/schema/audit.ts";
import {
  forgetMarkedSince,
  MARKING_STARTED,
  markAudit,
  markedSince,
  recordAuthentic,
} from "../../../src/server/audit/authentic.ts";
import { forgetSealerProgress, sealAuditLog, verifyAuditLog } from "../../../src/server/audit/segments.ts";
import {
  forgetRecentTamper,
  TAMPER_DETECTED,
  TAMPER_RESOLVED,
  tamperSummary,
} from "../../../src/server/trust/alerts.ts";
import { factories } from "../factories.ts";
import { migratedDatabase, testTrust } from "../helpers.ts";

const MINUTE = 60_000;

describe("the platform's mark on audit records", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const db = () => database().db as never;
  const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE);

  const write = async (values: Partial<typeof auditLog.$inferInsert> & { orgId: string | null }) => {
    const record = await markAudit(db(), {
      kind: "admin_change",
      actorType: "system",
      action: "platform:test:event",
      source: "test",
      ...values,
    });
    await database().db.insert(auditLog).values(record);
    return record;
  };
  const forge = (orgId: unknown, action: string, at: Date, mac: string | null = null, details = "{}") =>
    database().tamper(
      `insert into core_platform.audit_log (id, at, kind, org_id, actor_type, action, source, details, mac)
       values ($1, $2, 'admin_change', $3, 'system', $4, 'sql', $5, $6) returning id`,
      [newId(), at, orgId, action, details, mac],
    );

  // Marking began two hours ago here, so an unmarked record since then is one the platform didn't write.
  beforeAll(async () => {
    await write({ orgId: null, action: MARKING_STARTED, at: ago(120) });
    forgetMarkedSince(database().db);
  });

  it("verifies each record as the database stored it, whatever its values", async () => {
    const keys = await testTrust.keys();
    const org = await make.org();
    const upper = String(org.id).toUpperCase();
    const written = await write({
      orgId: upper,
      actorType: "user",
      actorId: newId().toUpperCase(),
      actorLabel: "Zoë <zoe@example.com>",
      resourceType: "platform::Org",
      resourceId: "x".repeat(200),
      determiningPolicies: ["b", "a"],
      details: {
        z: 1,
        a: { nested: [1.5, -0, 1e21, 12345678901234567890, null, "two\nlines"], empty: {} },
        dropped: undefined,
        when: new Date("2026-01-02T03:04:05.678Z"),
        emoji: "🙂",
      } as never,
    });
    const [stored] = await database().db.select().from(auditLog).where(eq(auditLog.id, written.id));
    if (!stored) throw new Error("the record wasn't stored");
    expect(stored.orgId).toBe(String(org.id));
    expect(recordAuthentic(keys, stored)).toBe(true);
    // Any field changed afterwards, or the mark of another record, doesn't verify.
    expect(recordAuthentic(keys, { ...stored, action: "platform:test:other" })).toBe(false);
    expect(recordAuthentic(keys, { ...stored, details: { ...stored.details, z: 2 } })).toBe(false);
    const other = await write({ orgId: String(org.id) });
    expect(recordAuthentic(keys, { ...stored, mac: other.mac })).toBe(false);
    expect(recordAuthentic(keys, { ...stored, mac: null })).toBe(false);
  });

  it("chains only what the platform wrote, and reports the rest", async () => {
    const keys = await testTrust.keys();
    const org = await make.org();
    const genuine = [
      await write({ orgId: String(org.id), at: ago(10) }),
      await write({ orgId: String(org.id), at: ago(9) }),
    ];
    // Someone with database access adds a record of their own, and another with a mark copied from a real one.
    const [plain] = await forge(org.id, "platform:test:forged", ago(8));
    const [copied] = await forge(org.id, "platform:test:forged", ago(7), genuine[0]?.mac);
    forgetRecentTamper();
    forgetSealerProgress(database().db);
    await sealAuditLog(db(), keys);
    const [segment] = await database().query<{ records: [string, number, string][] }>(
      "select records from core_platform.audit_segments where scope = $1 order by number desc limit 1",
      [`org:${org.id}`],
    );
    expect(segment?.records.map(([id]) => id).sort()).toEqual(genuine.map((record) => record.id).sort());
    const { problems } = await verifyAuditLog(db(), keys);
    expect(problems.filter((problem) => problem.scope === `org:${org.id}`)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ recordId: plain?.id, problem: "the record wasn't written by core-platform" }),
        expect.objectContaining({ recordId: copied?.id, problem: "the record wasn't written by core-platform" }),
      ]),
    );
    // Each raises an alert, which is itself a record the platform wrote.
    await expect
      .poll(async () => {
        const alerts = await database().db.select().from(auditLog).where(eq(auditLog.action, TAMPER_DETECTED));
        return alerts
          .filter((alert) => alert.orgId === String(org.id) && recordAuthentic(keys, alert))
          .map((alert) => [alert.details.check, alert.resourceId])
          .sort();
      })
      .toEqual(
        [
          ["audit-unmarked", copied?.id],
          ["audit-unmarked", plain?.id],
        ].sort(),
      );
    // The console's own regular check, of what closed lately, names them too, and not a record that's only late.
    await write({ orgId: String(org.id), at: ago(11) });
    const recent = await verifyAuditLog(db(), keys, { closedSince: ago(60) });
    expect(
      recent.problems
        .filter((problem) => problem.scope === `org:${org.id}`)
        .map((problem) => problem.recordId)
        .sort(),
    ).toEqual([plain?.id, copied?.id].sort());
  });

  it("keeps records from before marking began, which carry no mark", async () => {
    const keys = await testTrust.keys();
    const org = await make.org();
    const [old] = await forge(org.id, "platform:test:earlier", ago(180));
    forgetSealerProgress(database().db);
    await sealAuditLog(db(), keys);
    const chained = await database().query<{ records: [string, number, string][] }>(
      "select records from core_platform.audit_segments where scope = $1",
      [`org:${org.id}`],
    );
    expect(chained.flatMap((segment) => segment.records.map(([id]) => id))).toContain(old?.id);
    // The start of marking is the earliest record of it the platform wrote: one added with SQL can't move it.
    const since = await markedSince(db(), keys);
    await forge(null, MARKING_STARTED, ago(1000), "m1.1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    forgetMarkedSince(database().db);
    expect(await markedSince(db(), keys)).toBe(since);
  });

  it("doesn't let a record added with SQL clear a tamper notice", async () => {
    const org = await make.org();
    await write({ orgId: String(org.id), action: TAMPER_DETECTED, at: ago(30), details: { check: "digest" } });
    const noticed = await tamperSummary(db(), String(org.id), Date.now() + 10_000);
    expect(noticed?.count).toBe(1);
    await forge(org.id, TAMPER_RESOLVED, ago(5));
    expect((await tamperSummary(db(), String(org.id), Date.now() + 20_000))?.count).toBe(1);
    // The platform's own record of the repair does.
    await write({ orgId: String(org.id), action: TAMPER_RESOLVED, at: ago(4) });
    expect(await tamperSummary(db(), String(org.id), Date.now() + 30_000)).toBeNull();
  });
});
