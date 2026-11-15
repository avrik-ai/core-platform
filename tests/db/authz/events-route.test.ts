/**
 * POST /authz/events (feature 011, contracts/backend-api.md): module events a backend recorded, all or nothing,
 * idempotent by id, within the decision records' time window, with the backend as the `system` actor when it acted on
 * its own. Whether the module is on was checked when the event was recorded, so it isn't checked again here.
 */
import { v7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";

import { createBackendCredential } from "../../../src/server/authz/backend-credentials.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";
import { ledgerModule } from "../../authz/event-scenarios.ts";
import { apiCall } from "../api/call.ts";
import { migratedDatabase } from "../helpers.ts";
import { createTestAuthz, type TestAuthz, worlds } from "./helpers.ts";

describe("POST /authz/events", () => {
  const database = migratedDatabase();
  const { make, world } = worlds(database);
  let setup: TestAuthz;
  let key: string;
  beforeAll(async () => {
    setup = createTestAuthz(database(), { modules: [demoModule, ledgerModule] });
    await setup.authz.syncBuiltIns();
    key = (await createBackendCredential(database().db as never, { name: "Ledger worker" })).key;
  });

  const post = async (records: unknown[], token: string | undefined = key) => {
    const { response } = await apiCall(setup.auth, "POST", "/authz/events", {
      ...(token ? { token } : {}),
      json: { records },
    });
    return { status: response.status, body: (await response.json().catch(() => null)) as Record<string, unknown> };
  };
  const event = (org: unknown, app: unknown, extra: Record<string, unknown> = {}) => ({
    kind: "module_event",
    id: v7(),
    org: String(org),
    app: String(app),
    at: new Date().toISOString(),
    action: "ledger:entry:export",
    resource: { type: "ledger::Entry", id: "e-1" },
    details: { rows: 2 },
    ...extra,
  });
  const rows = async (org: unknown) =>
    (await database().query(
      "select * from core_platform.audit_log where org_id = $1 and kind = 'module_event' order by id",
      [org],
    )) as Record<string, unknown>[];

  it("records events with the caller as actor, or the backend as `system`, and the backend as source", async () => {
    const { org, user, appA } = await world();
    const account = await make.serviceAccount(org.id);
    const result = await post([
      event(org.id, appA.id, { principal: { type: "user", id: user.id } }),
      event(org.id, appA.id, { principal: { type: "service_account", id: account.id } }),
      event(org.id, appA.id),
      { ...event(org.id, appA.id, { action: "ledger:sync:run" }), resource: undefined, app: undefined },
    ]);
    expect(result).toEqual({ status: 202, body: { accepted: 4 } });
    const recorded = await rows(org.id);
    expect(recorded.map((row) => [row.actor_type, row.actor_label])).toEqual([
      ["user", user.email],
      ["service_account", account.name],
      ["system", "Ledger worker"],
      ["system", "Ledger worker"],
    ]);
    expect(recorded.every((row) => row.source === "Ledger worker" && row.module === "ledger")).toBe(true);
    expect(recorded[0]).toMatchObject({
      app_id: appA.id,
      resource_type: "ledger::Entry",
      resource_id: "e-1",
      details: { rows: 2 },
    });
    expect(recorded[3]).toMatchObject({ app_id: null, resource_type: null });
  });

  it("counts a resent event once", async () => {
    const { org, appA } = await world();
    const once = event(org.id, appA.id);
    expect((await post([once])).status).toBe(202);
    expect((await post([once])).status).toBe(202);
    expect(await rows(org.id)).toHaveLength(1);
  });

  it("accepts an event whose module was turned off after it happened, and an App removed since", async () => {
    const { org, appA } = await world();
    // appA has only the demo module on; the backend checked ledger was on when it recorded the event.
    const removed = await make.app(org.id, { name: "Gone", removed_at: new Date() });
    expect((await post([event(org.id, appA.id), event(org.id, removed.id)])).status).toBe(202);
    expect(await rows(org.id)).toHaveLength(2);
  });

  it("refuses the whole batch for one invalid event, naming each by index", async () => {
    const { org, appA } = await world();
    const other = await world();
    const old = new Date(Date.now() - 25 * 3_600_000).toISOString();
    const result = await post([
      event(org.id, appA.id),
      event(org.id, appA.id, { action: "ledger:entry:delete" }),
      event(org.id, other.appA.id),
      event(org.id, appA.id, { details: { apiKey: "x" } }),
      event(org.id, appA.id, { at: old }),
      event("00000000-0000-4000-8000-000000000000", appA.id),
      event(org.id, appA.id, { resource: { type: "ledger::Book", id: "b" } }),
    ]);
    expect(result.status).toBe(422);
    expect(result.body.problems).toEqual([
      { index: 1, reason: "ledger:entry:delete isn't a declared event" },
      { index: 2, reason: "the App isn't in the org" },
      { index: 3, reason: "details.apiKey: the name looks like a secret" },
      { index: 4, reason: "at is more than 10 minutes ahead or 24 hours behind" },
      { index: 5, reason: "the org isn't available" },
      { index: 6, reason: "ledger::Book isn't a resource type of ledger:entry:export" },
    ]);
    expect(await rows(org.id)).toEqual([]);
  });

  it("refuses an org scheduled for deletion", async () => {
    const { org, appA } = await world();
    await database().query("update core_platform.orgs set removed_at = now() where id = $1", [org.id]);
    const result = await post([event(org.id, appA.id)]);
    expect(result.body.problems).toEqual([{ index: 0, reason: "the org isn't available" }]);
  });

  it("refuses an empty or oversized body, and anything but the backend credential", async () => {
    expect((await post([])).body.problems).toEqual([{ index: -1, reason: "Send 1 to 500 records." }]);
    const { org, appA } = await world();
    expect((await post([event(org.id, appA.id)], "")).status).toBe(401);
  });
});
