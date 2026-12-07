import { describe, expect, it, vi } from "vitest";

const authorized = vi.hoisted(() => ({ allow: true, actions: [] as string[] }));

vi.mock("../../../src/server/authz/access.ts", async (original) => ({
  ...(await original<typeof import("../../../src/server/authz/access.ts")>()),
  authorizeRequest: async (_authz: object, _request: Request, action: string) => {
    authorized.actions.push(action);
    return authorized.allow
      ? { access: { identity: { orgId: "org-1" } } }
      : Response.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
  },
}));
vi.mock("../../../src/server/identity/services.ts", () => ({ authz: () => ({}) }));

const { SignInRequirementError } = await import("../../../src/server/auth/requirements.ts");
const { ProvisioningError } = await import("../../../src/server/directory/provisioning.ts");
const { RouteError } = await import("../../../src/server/identity/route-error.ts");
const { json, readJson, routeGroup } = await import("../../../src/server/identity/routes/route.ts");

const api = { summary: "A route", auth: "session" as const, responses: { 200: null } };
const [group, below] = routeGroup("/org/things", [
  { method: "GET", path: "/org/things", action: "platform:thing:read", api, handle: async () => json({ items: [] }) },
  {
    method: "PUT",
    path: "/org/things/:name",
    action: async (_request, params) => (params.name === "lift" ? "platform:thing:remove" : "platform:thing:manage"),
    api,
    handle: async ({ params, request }) => {
      const body = await readJson(request);
      if (params.name === "stale") throw new RouteError("stale");
      if (params.name === "taken") throw new RouteError("taken", "That domain is taken.");
      if (params.name === "lockout") throw new SignInRequirementError("lockout", "You'd be locked out.");
      if (params.name === "gone") throw new ProvisioningError("not-found", "Not found");
      return json({ name: params.name, body });
    },
  },
]);

const call = (method: string, path: string, body?: unknown) =>
  (path === "/org/things" ? group : below)?.handle(
    new Request(`http://localhost:3000/api/core-platform/v1${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    }),
  ) as Promise<Response>;

describe("routeGroup", () => {
  it("mounts the group's path and everything below it", () => {
    expect([group?.path, below?.path]).toEqual(["/org/things", "/org/things/*"]);
    expect(group?.routes?.().map((route) => `${route.method} ${route.path}`)).toEqual([
      "GET /org/things",
      "PUT /org/things/:name",
    ]);
  });

  it("answers matched routes no-store, with their params", async () => {
    const response = await call("PUT", "/org/things/a%20b", { x: 1 });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ name: "a b", body: { x: 1 } });
  });

  it("authorizes with the route's action, chosen from the request when it's a function", async () => {
    authorized.actions = [];
    await call("GET", "/org/things");
    await call("PUT", "/org/things/lift", {});
    await call("PUT", "/org/things/name", {});
    expect(authorized.actions).toEqual(["platform:thing:read", "platform:thing:remove", "platform:thing:manage"]);
  });

  it("answers 404 when authorization says no", async () => {
    authorized.allow = false;
    const response = await call("GET", "/org/things");
    authorized.allow = true;
    expect(response.status).toBe(404);
  });

  it("refuses unknown paths and methods with core's error body", async () => {
    expect((await call("GET", "/org/things/a/b")).status).toBe(404);
    const wrong = await call("DELETE", "/org/things/a");
    expect(wrong.status).toBe(405);
    expect(await wrong.json()).toMatchObject({ error: "method_not_allowed" });
  });

  it.each([
    ["stale", 409, "stale"],
    ["taken", 409, "taken"],
    ["lockout", 409, "lockout"],
    ["gone", 404, "not_found"],
  ])("maps a %s refusal to %i %s", async (name, status, code) => {
    const response = await call("PUT", `/org/things/${name}`, {});
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ error: code });
  });

  it("refuses a body that isn't a JSON object", async () => {
    const response = await call("PUT", "/org/things/a", [1, 2]);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: "invalid" });
  });
});
