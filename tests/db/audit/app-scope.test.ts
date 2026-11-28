/**
 * App-level audit readers (008 task T030; FR-014a, US2 scenario 7): an App Admin sees and exports only their Apps'
 * records, never records with no App, whatever the filters; and an Org Owner keeps reading and exporting while the org
 * is scheduled for deletion.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { BOM } from "../../../src/server/audit/csv.ts";
import { exportAuditRecords } from "../../../src/server/audit/export.ts";
import { getAuditRecord, listAuditRecords, scheduledDeletionAccess } from "../../../src/server/audit/records.ts";
import { userIdentity } from "../authz/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  auditWorlds,
  code,
  createTestAudit,
  DAY,
  listPage,
  parseCsv,
  pastWeek,
  readAll,
  seed,
  type TestAudit,
} from "./helpers.ts";

describe("App-level audit readers", () => {
  const database = migratedDatabase();
  let setup: TestAudit;
  const worlds = auditWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestAudit(database());
    await setup.authz.syncBuiltIns();
  });

  async function orgWithRecords() {
    const world = await worlds.org();
    const { org, sales, marketing } = world;
    const [inSales, inMarketing, orgWide, salesPage, marketingPage] = await seed(database, [
      {
        org: org.id,
        app: sales.id,
        action: "demo:project:read",
        decision: "deny",
        resourceType: "demo::Project",
        resourceId: "p-1",
      },
      {
        org: org.id,
        app: marketing.id,
        action: "demo:project:read",
        decision: "deny",
        resourceType: "demo::Project",
        resourceId: "p-1",
      },
      {
        org: org.id,
        kind: "admin_change",
        action: "platform:role:assigned",
        resourceType: "platform::Org",
        resourceId: String(org.id),
      },
      listPage({
        org: org.id,
        app: sales.id,
        items: [{ action: "demo:project:read", resourceType: "demo::Project", resourceId: "p-1", allowed: false }],
      }),
      listPage({
        org: org.id,
        app: marketing.id,
        items: [{ action: "demo:project:read", resourceType: "demo::Project", resourceId: "p-1", allowed: false }],
      }),
    ]);
    return { ...world, inSales, inMarketing, orgWide, salesPage, marketingPage };
  }

  it("shows an App Admin only their App's records, list pages included, whatever the filters", async () => {
    const { member, as, sales, marketing, inSales, salesPage, orgWide, inMarketing } = await orgWithRecords();
    const admin = await member([{ role: "platform:app-admin", app: sales.id }]);
    const access = as(admin);
    const ids = async (filters: Parameters<typeof listAuditRecords>[1]) =>
      (await listAuditRecords(access, { ...pastWeek(), ...filters }, { limit: 100 })).items
        .map((item) => item.id)
        .sort();

    const page = await listAuditRecords(access, pastWeek());
    expect(page.scope).toEqual({ apps: [String(sales.id)] });
    expect(page.items.map((item) => item.id).sort()).toEqual([inSales, salesPage].sort());
    expect(await ids({ kind: "admin_change" })).toEqual([]);
    expect(await ids({ resourceType: "platform::Org" })).toEqual([]);
    expect(await ids({ resourceType: "demo::Project", resourceId: "p-1", decision: "deny" })).toEqual(
      [inSales, salesPage].sort(),
    );
    expect(await ids({ appId: String(sales.id) })).toEqual([inSales, salesPage].sort());
    expect(await code(listAuditRecords(access, { appId: String(marketing.id) }))).toBe("not-found");
    expect(await code(getAuditRecord(access, String(orgWide)))).toBe("not-found");
    expect(await code(getAuditRecord(access, String(inMarketing)))).toBe("not-found");
    expect((await getAuditRecord(access, String(inSales))).id).toBe(inSales);
  });

  it("exports only the App Admin's Apps, and refuses another App", async () => {
    const { member, as, sales, marketing } = await orgWithRecords();
    const admin = await member([{ role: "platform:app-admin", app: sales.id }]);
    const result = await exportAuditRecords(as(admin), pastWeek());
    expect(result.count).toBe(2);
    const rows = parseCsv((await readAll(result.stream)).replace(BOM, ""));
    expect(rows).toHaveLength(3);
    expect(rows.slice(1).every((row) => row[7] === "Sales")).toBe(true);
    expect(await code(exportAuditRecords(as(admin), { ...pastWeek(), appId: String(marketing.id) }))).toBe("not-found");
  });

  it("shows an Org Owner every App's records and those with no App", async () => {
    const { ownerAccess, inSales, inMarketing, orgWide, salesPage, marketingPage } = await orgWithRecords();
    const page = await listAuditRecords(ownerAccess, pastWeek(), { limit: 100 });
    expect(page.scope).toBe("org");
    expect(page.items.map((item) => item.id).sort()).toEqual(
      [inSales, inMarketing, orgWide, salesPage, marketingPage].sort(),
    );
  });

  it("lets Org Owners read and export while the org is scheduled for deletion, and no one else", async () => {
    const { org, owner, member, orgWide } = await orgWithRecords();
    const auditor = await member([{ role: "platform:auditor" }]);
    await database().query("update core_platform.orgs set removed_at = now(), restorable_until = $2 where id = $1", [
      org.id,
      new Date(Date.now() + 30 * DAY),
    ]);
    const session = (person: Record<string, unknown>) => ({ ...userIdentity(person, org.id), orgId: null });
    const access = await scheduledDeletionAccess(setup.internals.authz, session(owner), String(org.id));
    const page = await listAuditRecords(access, pastWeek(), { limit: 100 });
    expect(page.items.map((item) => item.id)).toContain(orgWide);
    const exported = await exportAuditRecords(access, pastWeek());
    expect(exported.count).toBe(page.items.length);
    await readAll(exported.stream);

    expect(await code(scheduledDeletionAccess(setup.internals.authz, session(auditor), String(org.id)))).toBe(
      "not-found",
    );
    // A personal token or short-lived token of the owner's, made for another org or one App, doesn't reach it.
    for (const via of ["personal_token", "token"] as const) {
      const identity = { ...session(owner), via, appId: null };
      expect(await code(scheduledDeletionAccess(setup.internals.authz, identity as never, String(org.id)))).toBe(
        "not-found",
      );
    }
    // Once the deletion is final, not even the Org Owners.
    await database().query("update core_platform.orgs set restorable_until = null where id = $1", [org.id]);
    expect(await code(scheduledDeletionAccess(setup.internals.authz, session(owner), String(org.id)))).toBe(
      "not-found",
    );
    // A live org isn't read this way.
    const live = await worlds.org();
    expect(await code(scheduledDeletionAccess(setup.internals.authz, session(live.owner), String(live.org.id)))).toBe(
      "not-found",
    );
  });
});
