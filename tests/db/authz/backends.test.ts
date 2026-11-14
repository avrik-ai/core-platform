/**
 * Backend services' routes (004 task T056, research R15, contracts/http.md "Backend services"): bundles with ETags,
 * decision records stored once, and only backend credentials accepted.
 */
import { v7 } from "uuid";
import { beforeAll, describe, expect, it } from "vitest";

import { createServiceAccountKey } from "../../../src/server/auth/admin.ts";
import { createBackendCredential, revokeBackendCredential } from "../../../src/server/authz/backend-credentials.ts";
import { authzInternalsOf } from "../../../src/server/authz/internals.ts";
import { definitionView } from "../../../src/server/authz/routes.ts";
import { demoModule } from "../../auth-app/lib/demo-module.ts";
import { ledgerModule } from "../../authz/event-scenarios.ts";
import { apiCall } from "../api/call.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, createTestAuthz, type TestAuthz, worlds } from "./helpers.ts";

describe("backend routes", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestAuthz;
  let key: string;
  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
    key = (await createBackendCredential(database().db as never, { name: "Compliance backend" })).key;
  });

  // Every call goes through apiCall(), which checks each answer against the route's description (feature 008).
  const call = async (path: string, init: { method?: string; key?: string; etag?: string; json?: unknown } = {}) =>
    (
      await apiCall(setup.auth, init.method ?? "GET", `/authz${path}`, {
        ...(init.key !== "" ? { token: init.key ?? key } : {}),
        ...(init.etag ? { headers: { "if-none-match": init.etag } } : {}),
        ...(init.json ? { json: init.json } : {}),
      })
    ).response;

  it("serves an org's bundle with an ETag, 304 when unchanged, and a new ETag after a change", async () => {
    const { org, user } = await world();
    const first = await call(`/bundles/${org.id}`);
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag") as string;
    const bundle = await first.json();
    expect(bundle).toMatchObject({ format: 1, org: String(org.id) });
    expect(Object.values(bundle.policies).every((text) => typeof text === "string")).toBe(true);
    expect((await call(`/bundles/${org.id}`, { etag })).status).toBe(304);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    const changed = await call(`/bundles/${org.id}`, { etag });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(etag);
    expect((await changed.json()).assignments).toHaveLength(1);
  });

  it("lists module events, and puts the declarations' fingerprint in the ETag (feature 011)", async () => {
    const { org } = await world();
    const first = await call(`/bundles/${org.id}`);
    const etag = first.headers.get("etag") as string;
    expect(etag).toMatch(/^"\d+\.\d+\.[0-9a-f]{12}"$/);
    const bundle = await first.json();
    expect(bundle.version).toMatch(/^\d+\.\d+$/);
    expect(bundle.events).toEqual([]);

    // The same database, with a console that declares one more event: a new ETag, so no 304 for the old one.
    const withEvents = createTestAuthz(database(), { modules: [demoModule, ledgerModule] });
    const later = await apiCall(withEvents.auth, "GET", `/authz/bundles/${org.id}`, {
      token: key,
      headers: { "if-none-match": etag },
    });
    expect(later.response.status).toBe(200);
    expect(later.response.headers.get("etag")).not.toBe(etag);
    const events = (await later.response.json()).events;
    expect(events).toContainEqual({ id: "ledger:entry:export", resourceTypes: ["ledger::Entry"] });
    expect(events).toContainEqual({ id: "ledger:sync:run", resourceTypes: [] });
    expect(events.map((event: { id: string }) => event.id)).toEqual(
      [...events.map((event: { id: string }) => event.id)].sort(),
    );

    const ledger = definitionView(authzInternalsOf(withEvents.authz)).modules.find((module) => module.id === "ledger");
    expect(ledger?.events).toContainEqual({
      id: "ledger:entry:export",
      label: "Entry exported",
      description: "An entry was exported.",
      resourceTypes: ["ledger::Entry"],
    });
  });

  it("lists suspended members under disabled.users, with a new ETag", async () => {
    const { org, user } = await world();
    const etag = (await call(`/bundles/${org.id}`)).headers.get("etag") as string;
    await database().query(
      "update core_platform.org_members set status = 'suspended' where org_id = $1 and user_id = $2",
      [org.id, user.id],
    );
    const after = await call(`/bundles/${org.id}`, { etag });
    expect(after.status).toBe(200);
    expect((await after.json()).disabled.users).toEqual([String(user.id)]);
  });

  it("is not found for a removed org, and unauthenticated for other or revoked credentials", async () => {
    const { org } = await world();
    const removed = await make.org();
    await database().query("update core_platform.orgs set removed_at = now() where id = $1", [removed.id]);
    expect((await call(`/bundles/${removed.id}`)).status).toBe(404);
    expect((await call(`/bundles/${org.id}`, { key: "" })).status).toBe(401);
    const account = await make.serviceAccount(org.id);
    const apiKey = (
      await createServiceAccountKey(
        { db: authzInternalsOf(setup.authz).db, baseURL: BASE_URL },
        { serviceAccountId: String(account.id), name: "Not a backend" },
      )
    ).key;
    expect((await call(`/bundles/${org.id}`, { key: apiKey })).status).toBe(401);
    const revoked = await createBackendCredential(database().db as never, { name: `Revoked ${Date.now()}` });
    await revokeBackendCredential(database().db as never, { id: revoked.id });
    expect((await call(`/bundles/${org.id}`, { key: revoked.key })).status).toBe(401);
  });

  it("stores decision records once, with the credential's name as their source", async () => {
    const { org, user } = await world();
    const record = {
      id: v7(),
      org: String(org.id),
      app: null,
      at: new Date().toISOString(),
      principal: { type: "user", id: String(user.id) },
      action: "demo:project:read",
      resource: { type: "demo::Project", id: "p1" },
      decision: "allow",
      policies: ["policy-1"],
    };
    const batch = {
      ...record,
      id: v7(),
      resource: { type: "demo::Project" },
      decision: "deny",
      policies: ["policy-1"],
      items: [
        { resource: { type: "demo::Project", id: "p1" }, decision: "allow", policies: ["policy-1"] },
        { resource: { type: "demo::Project", id: "p2" }, decision: "deny", policies: [] },
      ],
    };
    expect((await call("/decisions", { method: "POST", json: { records: [record, batch] } })).status).toBe(202);
    expect((await call("/decisions", { method: "POST", json: { records: [record, batch] } })).status).toBe(202);
    const rows = await database().query<{
      source: string;
      actor_label: string;
      resource_id: string | null;
      details: { items?: unknown[] };
    }>(
      "select source, actor_label, resource_id, details from core_platform.audit_log where org_id = $1 and kind = 'authorization' order by at",
      [org.id],
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.source)).toEqual(["Compliance backend", "Compliance backend"]);
    expect(rows[0]?.actor_label).toBe(user.email);
    expect(rows.find((row) => row.resource_id === null)?.details.items).toHaveLength(2);
  });

  it("refuses a batch with any invalid record, naming its index, and stores nothing", async () => {
    const { org, user } = await world();
    const good = {
      id: v7(),
      org: String(org.id),
      at: new Date().toISOString(),
      principal: { type: "user", id: String(user.id) },
      action: "demo:project:read",
      resource: { type: "demo::Project", id: "p1" },
      decision: "allow",
      policies: [],
    };
    const mismatched = {
      ...good,
      id: v7(),
      resource: { type: "demo::Project" },
      decision: "allow",
      items: [{ resource: { type: "demo::Project", id: "p" }, decision: "deny", policies: [] }],
    };
    const unknownOrg = { ...good, id: v7(), org: v7() };
    const response = await call("/decisions", {
      method: "POST",
      json: { records: [good, mismatched, unknownOrg, { ...good, id: "not-a-uuid" }] },
    });
    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.problems.map((problem: { index: number }) => problem.index)).toEqual([1, 2, 3]);
    const [count] = await database().query("select count(*)::int as n from core_platform.audit_log where org_id = $1", [
      org.id,
    ]);
    expect(count?.n).toBe(0);
  });
});
