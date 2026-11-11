/**
 * Every cloud route (006 task T045; FR-027, FR-031): a member without the action gets 404 from each, callers without a
 * credential get 401, a cross-site session request is refused, responses aren't cached, and the access routes work
 * for backends with an API key. Calls go through apiCall, which checks each answer against the route's description
 * (feature 008, research R8).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { createPersonalToken } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { cloudInternalsOf } from "../../../src/server/cloud/internals.ts";
import { apiCall, type CallOptions } from "../api/call.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { createTestConsole, signedIn, testModules } from "../console/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, cloudWorlds, connectAccount, createTestCloud, type TestCloud } from "./helpers.ts";

describe("cloud routes", () => {
  const database = migratedDatabase();
  let setup: TestCloud;
  const worlds = cloudWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestCloud(database());
    await setup.authz.syncBuiltIns();
  });

  const tokenFor = async (userId: unknown, orgId: unknown) =>
    (
      await createPersonalToken(
        { db: internalsOf(setup.directory.auth).environment.db, baseURL: BASE_URL },
        {
          userId: String(userId),
          orgId: String(orgId),
          name: "Test",
          expiresAt: new Date(Date.now() + 86_400_000),
          viaSsoSession: false,
        },
      )
    ).token;

  const call = async (method: string, path: string, options: CallOptions = {}) =>
    (await apiCall(setup.directory.auth, method, path, options)).response;

  it("answers 404 from every route to a member without the action, with no-store caching", async () => {
    const { org, ownerAccess, member, sales } = await worlds.org();
    const { summary, setup: connection } = await connectAccount(ownerAccess);
    const plain = await member();
    const token = await tokenFor(plain.id, org.id);
    const ids: Record<string, string> = { accountId: summary.id, connectionId: connection.id };
    const routes = cloudInternalsOf(setup.cloud).routes;
    expect(routes.length).toBe(15);
    for (const route of routes) {
      const key = `${route.method} ${route.path}`;
      let path = route.path.replace(/:(\w+)/g, (_, name: string) => ids[name] ?? "x");
      if (route.path === "/cloud/usable") path += `?action=demo:cloudaccount:deploy&app=${sales.id}`;
      const body = route.path.endsWith("/access")
        ? { action: "demo:cloudaccount:deploy", appId: String(sales.id) }
        : {};
      const response = await call(route.method, path, { token, ...(route.method === "GET" ? {} : { json: body }) });
      if (key === "GET /cloud/usable") {
        // A list checked item by item, like feature 005's: empty for someone who may use none.
        expect(response.status, key).toBe(200);
        expect((await response.json()).items, key).toEqual([]);
      } else {
        expect(response.status, key).toBe(404);
      }
      expect(response.headers.get("cache-control"), key).toBe("no-store");
    }
  });

  it("answers 401 without a credential", async () => {
    for (const route of cloudInternalsOf(setup.cloud).routes) {
      const response = await call(route.method, route.path.replace(/:\w+/g, "x"));
      expect(response.status, `${route.method} ${route.path}`).toBe(401);
    }
  });

  it("serves managers, and backends using an App's accounts with a token", async () => {
    const { org, owner, ownerAccess, member, sales } = await worlds.org();
    const { summary } = await connectAccount(ownerAccess, { name: "Prod" });
    const managerToken = await tokenFor(owner.id, org.id);
    const list = await call("GET", "/cloud/accounts", { token: managerToken });
    expect(list.status).toBe(200);
    expect((await list.json()).items.map((a: { name: string }) => a.name)).toEqual(["Prod"]);
    const template = await call(
      "GET",
      `/cloud/connections/${(await (await call("POST", "/cloud/connections", { token: managerToken, json: { provider: "aws", name: "Dev", scope: { kind: "org" } } })).json()).id}/template`,
      {
        token: managerToken,
      },
    );
    expect(template.headers.get("content-disposition")).toMatch(/attachment; filename="avrik-access-/);
    const editor = await member([{ role: "demo:editor", app: sales.id }]);
    const editorToken = await tokenFor(editor.id, org.id);
    const usable = await call("GET", `/cloud/usable?action=demo:cloudaccount:deploy&app=${sales.id}`, {
      token: editorToken,
    });
    expect(usable.status).toBe(200);
    expect((await usable.json()).items.map((a: { id: string }) => a.id)).toEqual([summary.id]);
    const granted = await call("POST", `/cloud/accounts/${summary.id}/access`, {
      token: editorToken,
      json: { action: "demo:cloudaccount:deploy", appId: String(sales.id) },
    });
    expect(granted.status).toBe(200);
    expect(granted.headers.get("cache-control")).toBe("no-store");
    expect((await granted.json()).aws.sessionToken).toMatch(/^simulated-session-/);
    const refused = await call("POST", `/cloud/connections/x/complete`, {
      token: managerToken,
      json: { roleArn: "x" },
    });
    expect(refused.status).toBe(404);
  });

  it("answers every manager route with the body its description gives", async () => {
    const { org, owner, ownerAccess, sales } = await worlds.org();
    const { summary } = await connectAccount(ownerAccess, { name: "Described" });
    const token = await tokenFor(owner.id, org.id);
    const ok = async (method: string, path: string, json?: unknown) => {
      const called = await apiCall(setup.directory.auth, method, path, { token, ...(json ? { json } : {}) });
      expect(called.status, `${method} ${path}: ${called.text}`).toBeLessThan(300);
      return called.body as Record<string, unknown>;
    };
    const details = await ok("GET", `/cloud/accounts/${summary.id}`);
    expect(details).toMatchObject({ id: summary.id, canManage: true });
    const changed = await ok("PATCH", `/cloud/accounts/${summary.id}`, {
      base: details.base,
      name: "Described 2",
      scope: { kind: "apps", appIds: [String(sales.id)] },
      allowedRegions: ["eu-west-1"],
      defaultRegion: "eu-west-1",
    });
    expect(changed).toMatchObject({ name: "Described 2", scope: { kind: "apps" } });
    expect(await ok("POST", `/cloud/accounts/${summary.id}/test`)).toMatchObject({ trigger: "test" });
    const cloudSetup = await ok("GET", "/cloud/setup");
    await ok("PATCH", "/cloud/setup", { base: cloudSetup.base, defaultRegion: "eu-west-1", templateModules: null });
    const started = await ok("POST", "/cloud/connections", {
      provider: "aws",
      name: "Pending",
      scope: { kind: "org" },
    });
    await ok("GET", `/cloud/connections/${started.id}`);
    const restarted = await ok("POST", `/cloud/connections/${started.id}/restart`);
    await ok("DELETE", `/cloud/connections/${restarted.id}`);
    await ok("POST", `/cloud/accounts/${summary.id}/disconnect`, { base: changed.base, confirmName: "Described 2" });
    expect(await ok("GET", "/cloud/accounts?status=disconnected")).toMatchObject({ next: null, canManage: true });
  });

  it("answers 422 with the reason when completing fails, and 503 when the provider refuses access", async () => {
    const { org, owner, ownerAccess, member, sales } = await worlds.org();
    const token = await tokenFor(owner.id, org.id);
    const started = await (
      await call("POST", "/cloud/connections", {
        token,
        json: { provider: "aws", name: "Prod", expectedAccountId: "123456789012", scope: { kind: "org" } },
      })
    ).json();
    const failed = await call("POST", `/cloud/connections/${started.id}/complete`, {
      token,
      json: { roleArn: "arn:aws:iam::123456789012:role/missing-role" },
    });
    expect(failed.status).toBe(422);
    expect(await failed.json()).toMatchObject({ error: "connect_failed", code: "refused" });
    const { summary, account } = await connectAccount(ownerAccess);
    setup.simulator.setRole(`arn:aws:iam::${account}:role/avrik-access`, { kind: "refused" });
    const editor = await member([{ role: "demo:editor", app: sales.id }]);
    const unavailable = await call("POST", `/cloud/accounts/${summary.id}/access`, {
      token: await tokenFor(editor.id, org.id),
      json: { action: "demo:cloudaccount:deploy", appId: String(sales.id) },
    });
    expect(unavailable.status).toBe(503);
    expect((await unavailable.json()).error).toBe("unavailable");
  });

  it("answers 409 org_changed to a console page rendered for another org, and changes nothing", async () => {
    const shell = createTestConsole(database(), testModules(), { cloud: true });
    await shell.cp.authz.syncBuiltIns();
    const { make, assign } = worlds;
    const current = await make.org();
    const other = await make.org();
    const { person, userId } = await signedIn(shell, [current.id, other.id]);
    await assign({ org: current.id, role: builtInRole("platform:org-owner"), user: userId });
    const guarded = { "x-core-platform-org": String(other.id) };
    const read = await person.get(`${BASE_URL}/api/core-platform/v1/cloud/setup`, { headers: guarded });
    expect(read.status).toBe(409);
    expect(await read.json()).toMatchObject({ error: "org_changed" });
    const started = await person.request(`${BASE_URL}/api/core-platform/v1/cloud/connections`, {
      method: "POST",
      json: { provider: "aws", name: "Refused", scope: { kind: "org" } },
      headers: guarded,
    });
    expect(started.status).toBe(409);
    const [count] = await database().query<{ n: string }>(
      "select count(*) as n from core_platform.cloud_connections where org_id = $1",
      [current.id],
    );
    expect(Number(count?.n)).toBe(0);
    const same = await person.get(`${BASE_URL}/api/core-platform/v1/cloud/setup`, {
      headers: { "x-core-platform-org": String(current.id) },
    });
    expect(same.status).toBe(200);
  });
});
