/**
 * Module events in the console (feature 011, US1 and US3): recording through `access.audit`, refusals, the audit
 * fault switch, and reading them back through the list, the detail, the API and the filters, with App scoping.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { getAuditRecord, listAuditRecords } from "../../../src/server/audit/records.ts";
import { bindAccess } from "../../../src/server/authz/access.ts";
import { AuditWriteError } from "../../../src/server/authz/audit.ts";
import { EventRefusedError } from "../../../src/server/authz/events.ts";
import { ledgerModule, vaultModule } from "../../authz/event-scenarios.ts";
import { apiCall } from "../api/call.ts";
import { asServiceAccount, failNextAuditInsert } from "../authz/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditWorlds, createTestAudit, seed, type TestAudit, tokenFor } from "./helpers.ts";

describe("module events in the console", () => {
  const database = migratedDatabase();
  let setup: TestAudit;
  const worlds = auditWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestAudit(database(), [ledgerModule, vaultModule]);
    await setup.authz.syncBuiltIns();
  });

  /** An org whose Sales App has the ledger module on; Marketing has only demo. */
  async function org() {
    const world = await worlds.org();
    await database().query("update core_platform.apps set enabled_modules = $1 where id = $2", [
      JSON.stringify(["demo", "ledger", "vault"]),
      world.sales.id,
    ]);
    const entry = (app: unknown = world.sales.id) => ({ type: "ledger::Entry", id: "e-1", appId: String(app) });
    const rows = async () =>
      (await database().query("select * from core_platform.audit_log where org_id = $1 and kind = 'module_event'", [
        world.org.id,
      ])) as Record<string, unknown>[];
    return { ...world, entry, rows };
  }

  const refusal = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      if (error instanceof EventRefusedError) return error.reason;
      throw error;
    }
    throw new Error("expected a refusal");
  };

  it("writes a declared event before record() returns, with what the request says", async () => {
    const world = await org();
    const access = world.as(world.owner, world.sales.id);
    const { id } = await access.audit.record({
      action: "ledger:entry:export",
      resource: world.entry(),
      details: { rows: 120, durationMs: 85 },
    });
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const [row] = await world.rows();
    expect(row).toMatchObject({
      id,
      kind: "module_event",
      module: "ledger",
      org_id: world.org.id,
      app_id: world.sales.id,
      actor_type: "user",
      actor_id: world.owner.id,
      action: "ledger:entry:export",
      resource_type: "ledger::Entry",
      resource_id: "e-1",
      decision: null,
      source: "console",
      details: { durationMs: 85, rows: 120 },
    });
  });

  it("records an API key's service account as the actor", async () => {
    const world = await org();
    const account = await worlds.make.serviceAccount(world.org.id);
    const access = asServiceAccount(setup.authz, account, world.org.id, { appId: String(world.sales.id) });
    await access.audit.record({ action: "ledger:entry:export", resource: world.entry() });
    const [row] = await world.rows();
    expect(row).toMatchObject({ actor_type: "service_account", actor_id: account.id, details: {} });
  });

  it("takes the App from the request for events about no resource, or none at org level", async () => {
    const world = await org();
    await world.as(world.owner, world.sales.id).audit.record({ action: "ledger:sync:run" });
    await world.ownerAccess.audit.record({ action: "ledger:sync:run" });
    const apps = (await world.rows()).map((row) => row.app_id).sort();
    expect(apps).toEqual([world.sales.id, null].sort());
  });

  it("refuses undeclared events, secrets, credentials and a module that's off, writing nothing", async () => {
    const world = await org();
    const access = world.as(world.owner, world.sales.id);
    expect(await refusal(access.audit.record({ action: "ledger:entry:delete", resource: world.entry() }))).toBe(
      "ledger:entry:delete isn't a declared event",
    );
    expect(
      await refusal(
        access.audit.record({ action: "ledger:entry:export", resource: world.entry(), details: { apiKey: "x" } }),
      ),
    ).toBe("details.apiKey: the name looks like a secret");
    expect(
      await refusal(
        access.audit.record({
          action: "ledger:entry:export",
          resource: world.entry(),
          details: { note: `acp_abcd1234_${"Z".repeat(32)}` },
        }),
      ),
    ).toBe("details.note: the value looks like a credential");
    const marketing = world.as(world.owner, world.marketing.id);
    expect(
      await refusal(
        marketing.audit.record({ action: "ledger:entry:export", resource: world.entry(world.marketing.id) }),
      ),
    ).toBe("the module is off in the App");
    expect(
      await refusal(access.audit.record({ action: "ledger:entry:export", resource: world.entry(world.marketing.id) })),
    ).toBe("the resource is in another App");
    expect(await world.rows()).toEqual([]);
  });

  it("refuses another module's events through an access bound to a module", async () => {
    const world = await org();
    const bound = bindAccess(world.as(world.owner, world.sales.id), "vault");
    expect(await refusal(bound.audit.record({ action: "ledger:entry:export", resource: world.entry() }))).toBe(
      "ledger:entry:export isn't an event of module vault",
    );
    await bound.audit.record({ action: "vault:box:seal" });
    expect((await world.rows()).map((row) => row.module)).toEqual(["vault"]);
  });

  it("rejects with AuditWriteError when the audit log can't be written", async () => {
    const world = await org();
    failNextAuditInsert();
    await expect(
      world.as(world.owner, world.sales.id).audit.record({ action: "ledger:entry:export", resource: world.entry() }),
    ).rejects.toBeInstanceOf(AuditWriteError);
    expect(await world.rows()).toEqual([]);
  });

  it("lists module events with the module and the event's label, and shows their details", async () => {
    const world = await org();
    const access = world.as(world.owner, world.sales.id);
    const { id } = await access.audit.record({
      action: "ledger:entry:export",
      resource: world.entry(),
      details: { rows: 3 },
    });
    const page = await listAuditRecords(world.ownerAccess, { kind: "module_event" });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      id,
      kind: "module_event",
      module: { id: "ledger", label: "Ledger" },
      action: "ledger:entry:export",
      actionLabel: "Entry exported",
      app: { id: world.sales.id, name: "Sales" },
      decision: null,
    });
    const detail = await getAuditRecord(world.ownerAccess, id);
    expect(detail).toMatchObject({ module: { id: "ledger" }, details: { rows: 3 }, reasons: [], items: [] });
    const unfiltered = await listAuditRecords(world.ownerAccess, {});
    expect(unfiltered.items.some((item) => item.id === id)).toBe(true);
    expect(unfiltered.items.filter((item) => item.kind !== "module_event").every((item) => item.module === null)).toBe(
      true,
    );
  });

  it("serves them through the API, as described", async () => {
    const world = await org();
    await world
      .as(world.owner, world.sales.id)
      .audit.record({ action: "ledger:entry:export", resource: world.entry() });
    const token = await tokenFor(setup, world.owner.id, world.org.id);
    const listed = await apiCall(setup.directory.auth, "GET", "/audit?kind=module_event&module=ledger", { token });
    expect(listed.response.status).toBe(200);
    const body = (await listed.response.json()) as { items: { id: string; module: unknown }[] };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.module).toEqual({ id: "ledger", label: "Ledger" });
    const detail = await apiCall(setup.directory.auth, "GET", `/audit/${body.items[0]?.id}`, { token });
    expect(detail.response.status).toBe(200);
  });

  it("filters by kind, module and action, combined with the other filters (US3)", async () => {
    const world = await org();
    const hour = 3_600_000;
    const at = new Date(Date.now() - 2 * hour);
    await seed(database, [
      { org: world.org.id, app: world.sales.id, kind: "module_event", action: "ledger:entry:export", at },
      { org: world.org.id, app: world.sales.id, kind: "module_event", action: "ledger:sync:run", at },
      { org: world.org.id, kind: "module_event", action: "vault:box:seal", at, source: "vault-worker" },
      { org: world.org.id, app: world.sales.id, decision: "allow", action: "ledger:entry:read", at },
      { org: world.org.id, kind: "module_event", module: "retired", action: "retired:thing:done", at },
    ]);
    const list = async (filters: Parameters<typeof listAuditRecords>[1]) =>
      (
        await listAuditRecords(world.ownerAccess, { from: new Date(Date.now() - 3 * hour).toISOString(), ...filters })
      ).items
        .map((item) => item.action)
        .sort();
    expect(await list({ kind: "module_event" })).toEqual([
      "ledger:entry:export",
      "ledger:sync:run",
      "retired:thing:done",
      "vault:box:seal",
    ]);
    expect(await list({ module: "ledger" })).toEqual(["ledger:entry:export", "ledger:sync:run"]);
    expect(await list({ module: "ledger", action: "ledger:sync:run" })).toEqual(["ledger:sync:run"]);
    expect(await list({ module: "ledger", appId: String(world.marketing.id) })).toEqual([]);
    expect(await list({ module: "vault", source: "vault-worker" })).toEqual(["vault:box:seal"]);
    expect(await list({ module: "nothing" })).toEqual([]);
    // A module no longer in the console still lists, labelled by its id.
    const retired = (await listAuditRecords(world.ownerAccess, { module: "retired", from: at.toISOString() })).items[0];
    expect(retired).toMatchObject({ module: { id: "retired", label: "retired" }, actionLabel: null });
  });

  it("shows App Admins their Apps' module events, never org-level ones (US3)", async () => {
    const world = await org();
    const hour = 3_600_000;
    const at = new Date(Date.now() - 2 * hour);
    await seed(database, [
      { org: world.org.id, app: world.sales.id, kind: "module_event", action: "ledger:entry:export", at },
      { org: world.org.id, app: world.marketing.id, kind: "module_event", action: "ledger:entry:export", at },
      { org: world.org.id, kind: "module_event", action: "ledger:sync:run", at },
    ]);
    const admin = await world.member([{ role: "platform:app-admin", app: world.sales.id }]);
    const page = await listAuditRecords(world.as(admin), { kind: "module_event", from: at.toISOString() });
    expect(page.items.map((item) => item.app?.id)).toEqual([world.sales.id]);
    const auditor = await world.member([{ role: "platform:auditor" }]);
    expect(
      (await listAuditRecords(world.as(auditor), { kind: "module_event", from: at.toISOString() })).items,
    ).toHaveLength(3);
  });
});
