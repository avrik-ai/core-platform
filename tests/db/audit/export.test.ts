/**
 * Exporting the audit log (008 task T031; FR-018, FR-019, US2 scenario 5, SC-005): the same records as the list, the
 * header, UTC times and a BOM; formula escaping; the export's own record, written first, and refusal when it can't
 * be; the cap; and 100,000 records streamed in under 30 seconds.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { BOM } from "../../../src/server/audit/csv.ts";
import { AuditExportTooLargeError, exportAuditRecords } from "../../../src/server/audit/export.ts";
import { listAuditRecords } from "../../../src/server/audit/records.ts";
import { AuditWriteError, auditFaults } from "../../../src/server/authz/audit.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  auditWorlds,
  createTestAudit,
  HOUR,
  listPage,
  parseCsv,
  pastWeek,
  readAll,
  seed,
  type TestAudit,
} from "./helpers.ts";

const HEADER = [
  "Time (UTC)",
  "Kind",
  "Actor type",
  "Actor",
  "Action",
  "Resource type",
  "Resource ID",
  "App",
  "Decision",
  "Determining rules",
  "Source",
  "Details",
  "Module",
];

describe("exporting the audit log", () => {
  const database = migratedDatabase();
  let setup: TestAudit;
  const worlds = auditWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestAudit(database());
    await setup.authz.syncBuiltIns();
  });

  afterEach(() => {
    auditFaults.failNext = 0;
    setup.internals.limits.exportRows = 1_000_000;
  });

  const exported = async (orgId: unknown) =>
    database().query<{ details: { filters: Record<string, unknown>; count: number }; actor_id: string; at: Date }>(
      "select details, actor_id, at from core_platform.audit_log where org_id = $1 and action = 'platform:audit:exported'",
      [orgId],
    );

  it("holds the list's records for the same filters, with the header, UTC times and a BOM", async () => {
    const { org, owner, sales, ownerAccess } = await worlds.org();
    await seed(database, [
      {
        org: org.id,
        app: sales.id,
        actorId: owner.id,
        actorLabel: String(owner.email),
        decision: "deny",
        action: "demo:project:read",
        resourceType: "demo::Project",
        resourceId: "p-1",
        details: {
          reasons: [{ policy: "x", kind: "rule", role: "Editor", permissionSet: "Projects", rule: "Read projects" }],
        },
      },
      {
        org: org.id,
        kind: "admin_change",
        action: "platform:org:updated",
        details: { before: { name: "A" }, after: { name: "B" }, token: "hidden" },
      },
      listPage({
        org: org.id,
        app: sales.id,
        items: [{ action: "demo:project:read", resourceType: "demo::Project", resourceId: "p-2", allowed: true }],
      }),
      { org: org.id, at: new Date(Date.now() - 30 * HOUR), kind: "authentication", action: "platform:auth:sign-in" },
    ]);
    const filters = pastWeek();
    const list = await listAuditRecords(ownerAccess, filters, { limit: 100 });
    const result = await exportAuditRecords(ownerAccess, filters);
    expect(result.count).toBe(list.items.length);
    expect(result.filename).toBe(`audit-${org.slug}-${new Date().toISOString().slice(0, 10)}.csv`);
    const text = await readAll(result.stream);
    expect(text.startsWith(BOM)).toBe(true);
    const rows = parseCsv(text.slice(1));
    expect(rows[0]).toEqual(HEADER);
    expect(rows.slice(1).map((row) => row[0])).toEqual(list.items.map((item) => item.at));
    expect(rows.slice(1).every((row) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row[0] ?? ""))).toBe(true);
    const denied = rows.find((row) => row[8] === "deny");
    expect(denied?.slice(1, 10)).toEqual([
      "authorization",
      "user",
      String(owner.email),
      "demo:project:read",
      "demo::Project",
      "p-1",
      "Sales",
      "deny",
      "Editor › Projects › Read projects",
    ]);
    const change = rows.find((row) => row[4] === "platform:org:updated");
    expect(JSON.parse(change?.[11] ?? "{}")).toEqual({ before: { name: "A" }, after: { name: "B" } });
    const page = rows.find((row) => row[11]?.includes('"items"'));
    expect(JSON.parse(page?.[11] ?? "{}").items[0].resourceId).toBe("p-2");
  });

  it("writes values a spreadsheet would run as text", async () => {
    const { org, ownerAccess } = await worlds.org();
    await seed(database, [
      {
        org: org.id,
        kind: "admin_change",
        actorType: "user",
        actorId: org.id,
        actorLabel: "=1+1",
        action: "platform:test:changed",
      },
      { org: org.id, kind: "admin_change", resourceType: "demo::Project", resourceId: "@SUM(A1)", action: "+cmd" },
    ]);
    const text = await readAll((await exportAuditRecords(ownerAccess, pastWeek())).stream);
    expect(text).toContain(`"'=1+1"`);
    expect(text).toContain(`"'@SUM(A1)"`);
    expect(text).toContain(`"'+cmd"`);
    expect(text).not.toMatch(/(^|,)"[=+\-@]/m);
  });

  it("puts module events' module last, keeps the other columns where they were, and filters by module (feature 011)", async () => {
    const { org, sales, ownerAccess } = await worlds.org();
    await seed(database, [
      {
        org: org.id,
        app: sales.id,
        kind: "module_event",
        action: "notes:note:export",
        resourceType: "notes::Note",
        resourceId: "n-1",
        details: { length: 12, formula: "=1+1" },
      },
      { org: org.id, kind: "admin_change", action: "platform:org:updated" },
    ]);
    const all = parseCsv((await readAll((await exportAuditRecords(ownerAccess, pastWeek())).stream)).slice(1));
    expect(all[0]?.at(-1)).toBe("Module");
    const event = all.find((row) => row[1] === "module_event") as string[];
    expect(event[4]).toBe("notes:note:export");
    expect(JSON.parse(event[11] as string)).toEqual({ formula: "=1+1", length: 12 });
    expect(event[12]).toBe("notes");
    expect(all.find((row) => row[1] === "admin_change")?.[12]).toBe("");
    const onlyNotes = await exportAuditRecords(ownerAccess, { ...pastWeek(), module: "notes" });
    expect(onlyNotes.count).toBe(1);
    const kind = await exportAuditRecords(ownerAccess, { ...pastWeek(), kind: "module_event" });
    expect(parseCsv((await readAll(kind.stream)).slice(1))).toHaveLength(2);
  });

  it("records the export with its filters and count before streaming", async () => {
    const { org, owner, ownerAccess } = await worlds.org();
    await seed(database, [{ org: org.id }, { org: org.id }]);
    const filters = { ...pastWeek(), kind: "admin_change" as const };
    const result = await exportAuditRecords(ownerAccess, filters);
    // Nothing has been read from the stream yet, and the record is already there.
    const [record] = await exported(org.id);
    expect(record?.details).toEqual({ filters, count: 2 });
    expect(record?.actor_id).toBe(owner.id);
    expect(result.count).toBe(2);
    // A later export holds the first one's record, but not its own: it's written after the count.
    const open = await exportAuditRecords(ownerAccess, { kind: "admin_change" });
    const rows = parseCsv((await readAll(open.stream)).slice(1));
    expect(rows).toHaveLength(1 + open.count);
    expect(rows.some((row) => row[4] === "platform:audit:exported")).toBe(true);
    expect(open.count).toBe(3);
  });

  it("refuses the export when its record can't be written (FR-019)", async () => {
    const { org, ownerAccess } = await worlds.org();
    await seed(database, [{ org: org.id }]);
    // Fail the first audit write after the access check: the export's own record.
    const check = ownerAccess.check;
    ownerAccess.check = async (...args) => {
      const allowed = await check(...args);
      auditFaults.failNext = 1;
      return allowed;
    };
    await expect(exportAuditRecords(ownerAccess, pastWeek())).rejects.toBeInstanceOf(AuditWriteError);
    ownerAccess.check = check;
    expect(await exported(org.id)).toHaveLength(0);
  });

  it("refuses more records than the cap as too large", async () => {
    const { org, ownerAccess } = await worlds.org();
    await seed(database, [{ org: org.id }, { org: org.id }, { org: org.id }, { org: org.id }]);
    setup.internals.limits.exportRows = 3;
    const refused = exportAuditRecords(ownerAccess, pastWeek());
    await expect(refused).rejects.toBeInstanceOf(AuditExportTooLargeError);
    await expect(refused).rejects.toMatchObject({ code: "invalid" });
    expect(await exported(org.id)).toHaveLength(0);
    const narrower = await exportAuditRecords(ownerAccess, {
      ...pastWeek(),
      to: new Date(Date.now() - HOUR).toISOString(),
      kind: "authentication",
    });
    expect(narrower.count).toBe(0);
    expect(parseCsv((await readAll(narrower.stream)).slice(1))).toEqual([HEADER]);
  });

  it("streams 100,000 records in under 30 seconds (SC-005)", async () => {
    const { org, ownerAccess } = await worlds.org();
    await database().query(
      `insert into core_platform.audit_log (id, at, org_id, kind, actor_type, actor_id, actor_label, action, resource_type,
         resource_id, decision, source, details)
       select gen_random_uuid(), now() - interval '2 hours' - (n || ' milliseconds')::interval, $1, 'authorization', 'user', $1,
         'person' || (n % 50) || '@example.com', 'demo:project:read', 'demo::Project', 'p-' || n,
         case when n % 5 = 0 then 'deny' else 'allow' end, 'console', '{"via":"session"}'::jsonb
       from generate_series(1, 100000) as n`,
      [org.id],
    );
    const started = performance.now();
    const result = await exportAuditRecords(ownerAccess, {
      ...pastWeek(),
      kind: "authorization",
      action: "demo:project:read",
    });
    expect(result.count).toBe(100_000);
    const reader = result.stream.getReader();
    let bytes = 0;
    let lines = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      for (const byte of value) if (byte === 10) lines++;
    }
    const seconds = (performance.now() - started) / 1000;
    console.log(`SC-005 export: 100,000 records, ${(bytes / 1e6).toFixed(1)} MB in ${seconds.toFixed(1)} s`);
    expect(lines).toBe(100_001);
    expect(seconds).toBeLessThan(30);
  });
});
