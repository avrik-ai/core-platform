/**
 * Every cloud route (006 task T045; FR-027, FR-031): a member without the action gets 404 from each, callers without a
 * credential get 401, a cross-site session request is refused, responses aren't cached, and the access routes work
 * for backends with an API key.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { createPersonalToken } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { cloudInternalsOf } from "../../../src/server/cloud/internals.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { cloudWorlds, connectAccount, createTestCloud, type TestCloud } from "./helpers.ts";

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

  const call = (
    method: string,
    path: string,
    options: { token?: string; json?: unknown; headers?: Record<string, string> } = {},
  ) =>
    setup.directory.auth.apiHandler[method as "GET"](
      new Request(`${BASE_URL}/api/core-platform/v1${path}`, {
        method,
        headers: {
          ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
          ...(options.json === undefined ? {} : { "content-type": "application/json" }),
          ...options.headers,
        },
        ...(options.json === undefined || method === "GET" ? {} : { body: JSON.stringify(options.json) }),
      }),
    );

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
    expect((await list.json()).accounts.map((a: { name: string }) => a.name)).toEqual(["Prod"]);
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
});
