/**
 * The SCIM routes: the token routes answer 404, no-store, without their
 * action, and each success matches its description; `/scim/v2/*` is described for the API, and refuses a request with
 * no token, an unknown one or a revoked one.
 */

import { describe, expect, it } from "vitest";
import type { z } from "zod";

import { scimRoutes } from "../../../src/server/identity/routes/scim.ts";
import type { DescribedRoute } from "../../../src/server/index.ts";
import { migratedDatabase } from "../helpers.ts";
import { BASE_URL, fixtures } from "./console.ts";
import { API, ssoHarness } from "./harness.ts";
import { scimClient } from "./scim-client.ts";
import { scimOrg } from "./scim-org.ts";

const described: DescribedRoute[] = scimRoutes.flatMap((route) => route.routes?.() ?? []);
const unique = [...new Map(described.map((route) => [`${route.method} ${route.path}`, route])).values()];

async function matchesDescription(method: string, path: string, response: Response) {
  const route = unique.find((candidate) => candidate.method === method && candidate.path === path);
  const schema = route?.api?.responses[response.status as 200 | 201 | 204];
  expect(schema, `${method} ${path} doesn't declare ${response.status}`).toBeDefined();
  if (schema === null) {
    expect(await response.text()).toBe("");
    return;
  }
  const parsed = (schema as z.ZodType).safeParse(await response.json());
  expect(parsed.success, `${method} ${path}: ${parsed.error?.message}`).toBe(true);
}

describe("the SCIM routes", () => {
  const database = migratedDatabase();
  const harness = ssoHarness(database);

  it("describe the token routes and every SCIM endpoint", () => {
    const names = unique.map((route) => `${route.method} ${route.path}`);
    expect(names.filter((name) => name.includes("/org/scim")).sort()).toEqual(
      [
        "GET /org/scim/tokens",
        "POST /org/scim/tokens",
        "POST /org/scim/tokens/:id/replace",
        "DELETE /org/scim/tokens/:id",
      ].sort(),
    );
    for (const kind of ["Users", "Groups"]) {
      for (const name of [`GET /scim/v2/${kind}`, `POST /scim/v2/${kind}`, `PATCH /scim/v2/${kind}/:id`]) {
        expect(names).toContain(name);
      }
    }
    expect(names).toContain("GET /scim/v2/ServiceProviderConfig");
    for (const route of unique) expect(route.api?.summary).toBeTruthy();
    for (const route of unique.filter((candidate) => candidate.path.startsWith("/scim/v2"))) {
      expect(route.api?.auth).toBe("none");
    }
  });

  it("answer 404, no-store, without the action, and match their descriptions with it", async () => {
    const setup = harness.setup();
    const make = fixtures(setup);
    const org = await scimOrg(harness);
    const { person: member } = await make.person(org.orgId, null);
    const { person: auditor } = await make.person(org.orgId, "platform:auditor");
    for (const [person, method, allowed] of [
      [member, "GET", false],
      [member, "POST", false],
      [member, "DELETE", false],
      [auditor, "GET", true],
      [auditor, "POST", false],
      [auditor, "DELETE", false],
    ] as const) {
      const path = method === "DELETE" ? `${API}/org/scim/tokens/${org.tokenId}` : `${API}/org/scim/tokens`;
      const response = await person.request(path, {
        method,
        ...(method === "POST" ? { json: { name: "Other" } } : {}),
      });
      if (allowed) expect(response.status).toBe(200);
      else {
        expect(response.status, `${method} ${path}`).toBe(404);
        expect(response.headers.get("cache-control")).toBe("no-store");
      }
    }
    await matchesDescription("GET", "/org/scim/tokens", await org.admin.get(`${API}/org/scim/tokens`));
    await matchesDescription("POST", "/org/scim/tokens", await org.admin.post(`${API}/org/scim/tokens`, { name: "B" }));
    await matchesDescription(
      "DELETE",
      "/org/scim/tokens/:id",
      await org.admin.delete(`${API}/org/scim/tokens/${org.tokenId}`),
    );
  });

  it("refuse SCIM with no token, an unknown one or a revoked one", async () => {
    const setup = harness.setup();
    const org = await scimOrg(harness);
    const none = await setup.cp.api.GET(new Request(`${BASE_URL}${API}/scim/v2/Users`));
    expect(none.status).toBe(401);
    const unknown = scimClient(setup.cp, `scim_abcdefgh_${"A".repeat(32)}`);
    expect((await unknown.call("GET", "/Users")).status).toBe(401);
    await org.admin.delete(`${API}/org/scim/tokens/${org.tokenId}`);
    expect((await org.client.createUser(org.mail("after-revoke"))).status).toBe(401);
  });
});
