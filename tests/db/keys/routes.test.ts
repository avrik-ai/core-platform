/**
 * The /service-accounts routes (008 task T017; contracts/http.md): 401 without a credential, the same 404 for members,
 * other orgs and missing records, an App Admin limited to their App, the whole lifecycle for an Org Admin, ErrorBody
 * errors, and every response checked against its description by apiCall().
 */
import { beforeAll, describe, expect, it } from "vitest";

import { createPersonalToken } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { assignRole } from "../../../src/server/authz/admin.ts";
import { keysInternalsOf } from "../../../src/server/keys/internals.ts";
import { apiCall } from "../api/call.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, createTestKeys, keysWorlds, makeServiceAccount, type TestKeys } from "./helpers.ts";

const MISSING = "00000000-0000-4000-8000-000000000009";

type Summary = { id: string; base: string; usableKeys: number; appId: string | null; status: string };
type Created = { key: string; summary: { id: string; status: string; prefix: string } };

describe("service account routes", () => {
  const database = migratedDatabase();
  let setup: TestKeys;
  const worlds = keysWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestKeys(database());
    await setup.authz.syncBuiltIns();
  });

  const tokenFor = async (person: Record<string, unknown>, orgId: unknown) =>
    (
      await createPersonalToken(
        { db: internalsOf(setup.directory.auth).environment.db, baseURL: BASE_URL },
        {
          userId: String(person.id),
          orgId: String(orgId),
          name: `Test ${Math.random()}`,
          expiresAt: new Date(Date.now() + 86_400_000),
          viaSsoSession: false,
        },
      )
    ).token;

  const call = (method: string, path: string, options: { token?: string; json?: unknown } = {}) =>
    apiCall(setup.directory.auth, method, path, options);

  const routes = () => keysInternalsOf(setup.keys).routes;
  const pathOf = (path: string, ids: Record<string, string>) =>
    path.replace(/:(\w+)/g, (_, name: string) => ids[name] ?? MISSING) +
    (path === "/service-accounts/:id" ? "?confirmKeys=0" : "");
  const bodyOf = (method: string, path: string): unknown => {
    if (method === "GET" || method === "DELETE") return undefined;
    if (path.endsWith("/rotate")) return { overlap: "1h" };
    if (path.endsWith("/keys")) return { name: "Key", days: 30 };
    if (path === "/service-accounts/:id") return { name: "Renamed", base: "x" };
    if (path === "/service-accounts") return { name: `Agent ${Math.random()}` };
    return {};
  };

  it("describes ten routes and answers 401 with WWW-Authenticate to every one without a credential", async () => {
    expect(routes().map((route) => `${route.method} ${route.path}`)).toEqual([
      "GET /service-accounts",
      "POST /service-accounts",
      "GET /service-accounts/:id",
      "PATCH /service-accounts/:id",
      "POST /service-accounts/:id/disable",
      "POST /service-accounts/:id/enable",
      "DELETE /service-accounts/:id",
      "POST /service-accounts/:id/keys",
      "POST /service-accounts/:id/keys/:keyId/rotate",
      "DELETE /service-accounts/:id/keys/:keyId",
    ]);
    for (const route of routes()) {
      const json = bodyOf(route.method, route.path);
      const answer = await call(route.method, pathOf(route.path, {}), json === undefined ? {} : { json });
      expect(answer.status, `${route.method} ${route.path}`).toBe(401);
      expect(answer.body).toMatchObject({ error: "unauthenticated", message: expect.any(String) });
      expect(answer.response.headers.get("www-authenticate")).toBe('Bearer realm="core-platform"');
    }
  });

  it("answers the same 404 to a member, another org's admin and an App Admin of another App", async () => {
    const world = await worlds.org();
    const { org, ownerAccess, marketing, sales } = world;
    const account = await makeServiceAccount(ownerAccess, { appId: sales.id });
    const created = await call("POST", `/service-accounts/${account.id}/keys`, {
      token: await tokenFor(world.owner, org.id),
      json: { name: "Seen", days: 30 },
    });
    const ids = { id: account.id, keyId: (created.body as Created).summary.id };
    const other = await worlds.org();
    const callers = {
      member: await tokenFor(await world.member(), org.id),
      otherOrg: await tokenFor(other.owner, other.org.id),
      otherApp: await tokenFor(await world.appAdmin(marketing), org.id),
    };
    for (const [who, token] of Object.entries(callers)) {
      for (const route of routes()) {
        const key = `${who}: ${route.method} ${route.path}`;
        const json = bodyOf(route.method, route.path);
        const answer = await call(route.method, pathOf(route.path, ids), { token, ...(json ? { json } : {}) });
        if (route.path === "/service-accounts" && who === "otherOrg") {
          // Their own org's routes work; this org's records never appear.
          expect(answer.status, key).toBe(route.method === "GET" ? 200 : 201);
          if (route.method === "GET") expect(JSON.stringify(answer.body), key).not.toContain(account.id);
          continue;
        }
        if (route.path === "/service-accounts" && route.method === "GET" && who === "otherApp") {
          expect(answer.status, key).toBe(200);
          expect((answer.body as { items: unknown[] }).items, key).toEqual([]);
          continue;
        }
        expect(answer.status, key).toBe(404);
        expect(answer.body, key).toEqual({ error: "not_found", message: "Not found." });
        expect(answer.response.headers.get("cache-control"), key).toBe("no-store");
      }
    }
    // A missing record is the same 404 for an Org Owner.
    const owner = await tokenFor(world.owner, org.id);
    expect((await call("GET", `/service-accounts/${MISSING}`, { token: owner })).status).toBe(404);
    expect((await call("GET", "/service-accounts/not-a-uuid", { token: owner })).status).toBe(404);
  });

  it("takes an Org Admin through the whole lifecycle", async () => {
    const world = await worlds.org();
    const { org, sales } = world;
    const token = await tokenFor(await world.orgAdmin(), org.id);

    const created = await call("POST", "/service-accounts", {
      token,
      json: { name: "Pipeline", description: "Deploys", appId: String(sales.id) },
    });
    expect(created.status).toBe(201);
    const account = created.body as Summary;
    expect(account).toMatchObject({ appId: sales.id, status: "active", usableKeys: 0 });

    const listed = await call("GET", `/service-accounts?app=${sales.id}&limit=10`, { token });
    expect(listed.body).toMatchObject({ items: [{ id: account.id }], next: null, canManageOrg: true });

    const renamed = await call("PATCH", `/service-accounts/${account.id}`, {
      token,
      json: { name: "Pipeline 2", base: account.base },
    });
    expect(renamed.status).toBe(200);
    const stale = await call("PATCH", `/service-accounts/${account.id}`, {
      token,
      json: { name: "Pipeline 3", base: account.base },
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ error: "stale", message: expect.any(String) });

    const badDays = await call("POST", `/service-accounts/${account.id}/keys`, { token, json: { name: "K", days: 7 } });
    expect(badDays.status).toBe(422);
    expect(badDays.body).toMatchObject({ error: "invalid", message: expect.stringMatching(/30, 90, 180, 365/) });

    const key = await call("POST", `/service-accounts/${account.id}/keys`, { token, json: { name: "K", days: 30 } });
    expect(key.status).toBe(201);
    const { key: secret, summary } = key.body as Created;
    expect(secret).toMatch(/^acp_/);
    const duplicate = await call("POST", `/service-accounts/${account.id}/keys`, {
      token,
      json: { name: "k", days: 30 },
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toMatchObject({ error: "taken", field: "name" });

    const details = await call("GET", `/service-accounts/${account.id}`, { token });
    expect(details.status).toBe(200);
    expect(details.text).not.toContain(secret.slice(13));
    expect(details.body).toMatchObject({ keys: [{ id: summary.id, status: "active" }], canManage: true });

    const rotated = await call("POST", `/service-accounts/${account.id}/keys/${summary.id}/rotate`, {
      token,
      json: { overlap: "1d" },
    });
    expect(rotated.status).toBe(201);
    expect(rotated.body).toMatchObject({ old: { id: summary.id, status: "overlap" } });
    const again = await call("POST", `/service-accounts/${account.id}/keys/${summary.id}/rotate`, {
      token,
      json: { overlap: "1d" },
    });
    expect(again.status).toBe(422);
    expect(again.body).toMatchObject({ error: "invalid", message: expect.stringContaining("overlap ends") });
    // A key named under the wrong service account is not found.
    const elsewhere = await makeServiceAccount(world.ownerAccess);
    expect((await call("DELETE", `/service-accounts/${elsewhere.id}/keys/${summary.id}`, { token })).status).toBe(404);

    const revoked = await call("DELETE", `/service-accounts/${account.id}/keys/${summary.id}`, { token });
    expect(revoked.status).toBe(200);
    expect(revoked.body).toMatchObject({ id: summary.id, status: "revoked" });

    expect((await call("POST", `/service-accounts/${account.id}/disable`, { token })).body).toMatchObject({
      status: "disabled",
    });
    expect((await call("POST", `/service-accounts/${account.id}/enable`, { token })).body).toMatchObject({
      status: "active",
    });

    const wrongCount = await call("DELETE", `/service-accounts/${account.id}?confirmKeys=0`, { token });
    expect(wrongCount.status).toBe(422);
    expect(wrongCount.body).toMatchObject({ error: "invalid", field: "confirmKeys" });
    const removed = await call("DELETE", `/service-accounts/${account.id}?confirmKeys=1`, { token });
    expect(removed.status).toBe(204);
    expect((await call("GET", `/service-accounts/${account.id}`, { token })).status).toBe(404);
  });

  it("limits an App Admin to their App, and answers escalation with what's missing", async () => {
    const world = await worlds.org();
    const { org, sales } = world;
    const salesAdmin = await world.appAdmin(sales);
    const token = await tokenFor(salesAdmin, org.id);
    expect((await call("POST", "/service-accounts", { token, json: { name: "Org one" } })).status).toBe(404);
    const created = await call("POST", "/service-accounts", { token, json: { name: "Sales one", appId: sales.id } });
    expect(created.status).toBe(201);
    const account = created.body as Summary;
    const listed = await call("GET", "/service-accounts", { token });
    expect(listed.body).toMatchObject({ items: [{ id: account.id }], canManageOrg: false });

    // The service account holds more in the App than the App Admin does.
    await assignRole(world.ownerAccess, {
      roleId: builtInRole("demo:owner"),
      principal: { type: "service_account", id: account.id },
      appId: String(sales.id),
    });
    const refused = await call("POST", `/service-accounts/${account.id}/keys`, {
      token,
      json: { name: "K", days: 30 },
    });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: "escalation", missing: expect.arrayContaining([expect.any(Object)]) });
  });

  it("refuses malformed bodies with an ErrorBody", async () => {
    const world = await worlds.org();
    const token = await tokenFor(world.owner, world.org.id);
    const answer = await apiCall(setup.directory.auth, "POST", "/service-accounts", {
      token,
      headers: { "content-type": "application/json" },
      body: "not json",
    });
    expect(answer.status).toBe(422);
    expect(answer.body).toMatchObject({ error: "invalid", message: expect.any(String) });
    const long = await call("POST", "/service-accounts", { token, json: { name: "x".repeat(201) } });
    expect(long.status).toBe(422);
    expect(long.body).toMatchObject({ error: "invalid", fields: [{ path: "name" }] });
  });
});
