/**
 * Every route in feature 009's contracts/http.md (task T068): a caller without `platform:license:manage` gets 404; a
 * cross-site request with a session cookie is refused; a mismatched `x-core-platform-org` gets 409 org-changed;
 * responses aren't cached; and each mutating route writes its audit action.
 */
import { describe, expect, it } from "vitest";

import { licensingForAuth } from "../../../src/server/license/internals.ts";
import { builtInRole, worlds } from "../authz/helpers.ts";
import { signedIn } from "../console/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditActions, licenseWorld } from "./helpers.ts";

const CONTRACT = [
  "GET /license",
  "PUT /license",
  "DELETE /license",
  "PUT /license/modules/:module/seats/:user",
  "DELETE /license/modules/:module/seats/:user",
] as const;

describe("license routes (contracts/http.md)", () => {
  const database = migratedDatabase();
  const world = licenseWorld(database);
  const { make, assign } = worlds(database);

  async function person(role: string) {
    const w = world();
    const org = await make.org({ slug: `routes-${Math.random().toString(36).slice(2, 9)}` });
    const member = await signedIn(w.setup, [org.id]);
    await assign({ org: org.id, role: builtInRole(role), user: member.userId });
    const call = (method: string, path: string, json?: unknown, headers: Record<string, string> = {}) =>
      member.person.request(`/api/core-platform/v1${path}`, {
        method,
        headers: { "x-core-platform-org": String(org.id), ...headers },
        ...(json === undefined ? {} : { json }),
      });
    return { w, org, member, call };
  }

  const pathOf = (route: string, userId: string) =>
    route.split(" ")[1]?.replace(":module", "reports").replace(":user", userId) ?? "/";

  it("registers every contract route", () => {
    const registered = new Set(
      licensingForAuth(world().setup.cp.auth).routes.map((route) => `${route.method} ${route.path}`),
    );
    for (const route of CONTRACT) expect(registered.has(route), route).toBe(true);
  });

  it("answers an Org Admin, who manages the license since feature 013", async () => {
    const { call } = await person("platform:org-admin");
    expect((await call("GET", "/license")).status).toBe(200);
  });

  it("answers 404 with no-store to a Security Admin, who lacks platform:license:manage, on every route", async () => {
    const { member, call } = await person("platform:security-admin");
    for (const route of CONTRACT) {
      const [method = "GET"] = route.split(" ");
      const response = await call(method, pathOf(route, member.userId), method === "PUT" ? { key: "x" } : undefined);
      expect(response.status, route).toBe(404);
      expect(response.headers.get("cache-control"), route).toBe("no-store");
    }
  });

  it("refuses a cross-site request that carries a session cookie, and an org the caller can't enter", async () => {
    const { member, call } = await person("platform:org-owner");
    for (const route of CONTRACT.filter((item) => !item.startsWith("GET"))) {
      const [method = "PUT"] = route.split(" ");
      const evil = await call(method, pathOf(route, member.userId), {}, { origin: "https://evil.example" });
      expect(evil.status, route).toBe(403);
    }
    // Feature 013: a request naming an org the caller can't enter acts in no org.
    const elsewhere = await call("GET", "/license", undefined, {
      "x-core-platform-org": "00000000-0000-7000-8000-000000000000",
    });
    expect(elsewhere.status).toBe(404);
    expect((await elsewhere.json()).error).toBe("not_found");
  });

  it("answers with no-store and writes each mutating route's audit action", async () => {
    const { w, org, member, call } = await person("platform:org-owner");
    await make.entitlement(org.id, { module_id: "reports", limits: { seats: 2 } });
    const view = await call("GET", "/license");
    expect(view.status).toBe(200);
    expect(view.headers.get("cache-control")).toBe("no-store");
    const refused = await call("PUT", "/license", { key: "not a key" });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: "invalid", reason: "malformed" });
    // The key keeps the seat limit: a source without one would make seats unlimited (research R6).
    const key = await w.keyFor(org.id, 365, { modules: { reports: { seats: 2 } } });
    expect((await call("PUT", "/license", { key })).status).toBe(200);
    expect((await call("PUT", `/license/modules/reports/seats/${member.userId}`)).status).toBe(204);
    expect((await call("DELETE", `/license/modules/reports/seats/${member.userId}`)).status).toBe(204);
    expect((await call("DELETE", "/license")).status).toBe(204);
    const actions = [
      ...(await auditActions(database, org.id, "license.")),
      ...(await auditActions(database, org.id, "seat.")),
    ].map((row) => row.action);
    expect(actions.sort()).toEqual(["license.added", "license.removed", "seat.assigned", "seat.released"]);
  });
});
