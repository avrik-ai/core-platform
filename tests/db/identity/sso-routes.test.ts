/**
 * The domain and connection routes: without its action, every route
 * answers 404 with `no-store`, the same as a missing record; another org's records are 404 too; and each success
 * matches the response its `api` description declares.
 */

import { describe, expect, it } from "vitest";
import type { z } from "zod";

import { domainRoutes } from "../../../src/server/identity/routes/domains.ts";
import { ssoRoutes } from "../../../src/server/identity/routes/sso.ts";
import type { DescribedRoute } from "../../../src/server/index.ts";
import { migratedDatabase } from "../helpers.ts";
import { fixtures } from "./console.ts";
import { API, connectionBody, ssoHarness, ssoOrg } from "./harness.ts";

const described: DescribedRoute[] = [domainRoutes({ sso: true })[0], ssoRoutes[0]].flatMap(
  (group) => group?.routes?.() ?? [],
);

function describedRoute(method: string, path: string): DescribedRoute {
  const route = described.find((candidate) => candidate.method === method && candidate.path === path);
  if (!route) throw new Error(`No described route ${method} ${path}`);
  return route;
}

/** Checks a response against the route's declared success schema. */
async function matchesDescription(method: string, path: string, response: Response) {
  const route = describedRoute(method, path);
  const schema = route.api?.responses[response.status as 200 | 201 | 204];
  expect(schema, `${method} ${path} doesn't declare ${response.status}`).toBeDefined();
  if (schema === null) {
    expect(await response.text()).toBe("");
    return;
  }
  const parsed = (schema as z.ZodType).safeParse(await response.json());
  expect(parsed.success, `${method} ${path}: ${parsed.error?.message}`).toBe(true);
}

describe("the SSO routes", () => {
  const database = migratedDatabase();
  const harness = ssoHarness(database);

  it("describe every route the contract lists", () => {
    expect(described.map((route) => `${route.method} ${route.path}`).sort()).toEqual(
      [
        "GET /org/domains",
        "POST /org/domains",
        "POST /org/domains/:domain/verify",
        "DELETE /org/domains/:domain",
        "PUT /org/domains/:domain/sso-required",
        "GET /org/sso/providers",
        "POST /org/sso/providers",
        "PUT /org/sso/providers/:id",
        "DELETE /org/sso/providers/:id",
        "POST /org/sso/providers/:id/test",
        "GET /org/sso/domains",
      ].sort(),
    );
    for (const route of described) expect(route.api?.summary).toBeTruthy();
  });

  it("answer 404, no-store, to a member without the action, and change routes to an Auditor", async () => {
    const org = await ssoOrg(harness);
    const make = fixtures(harness.setup());
    const { person: member } = await make.person(org.orgId, null);
    const { person: auditor } = await make.person(org.orgId, "platform:auditor");
    const calls: [string, string, unknown?][] = [
      ["GET", "/org/domains"],
      ["POST", "/org/domains", { domain: `new-${org.domain}` }],
      ["POST", `/org/domains/${org.domain}/verify`],
      ["DELETE", `/org/domains/${org.domain}`],
      ["PUT", `/org/domains/${org.domain}/sso-required`, { required: true }],
      ["PUT", `/org/domains/${org.domain}/sso-required`, { required: false }],
      ["GET", "/org/sso/providers"],
      ["POST", "/org/sso/providers", connectionBody(harness, "oidc", "new-one", [org.domain])],
      ["PUT", `/org/sso/providers/${org.providerId}`, { domains: [org.domain], base: "x", kind: "saml", config: {} }],
      ["DELETE", `/org/sso/providers/${org.providerId}`],
      ["POST", `/org/sso/providers/${org.providerId}/test`],
      ["GET", "/org/sso/domains"],
    ];
    for (const [method, path, body] of calls) {
      const init = { method, ...(body === undefined ? {} : { json: body }) };
      const response = await member.request(`${API}${path}`, init);
      expect(response.status, `${method} ${path} as a member`).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const reads = method === "GET" || path.endsWith("/test");
      const asAuditor = await auditor.request(`${API}${path}`, init);
      if (!reads) expect(asAuditor.status, `${method} ${path} as an Auditor`).toBe(404);
    }
  });

  it("answer 404 for another org's domains and connections", async () => {
    const mine = await ssoOrg(harness);
    const theirs = await ssoOrg(harness);
    for (const [method, path] of [
      ["POST", `/org/domains/${theirs.domain}/verify`],
      ["DELETE", `/org/domains/${theirs.domain}`],
      ["PUT", `/org/domains/${theirs.domain}/sso-required`],
      ["DELETE", `/org/sso/providers/${theirs.providerId}`],
      ["POST", `/org/sso/providers/${theirs.providerId}/test`],
    ] as const) {
      const response = await mine.admin.request(`${API}${path}`, {
        method,
        ...(method === "PUT" ? { json: { required: false } } : {}),
      });
      expect(response.status, `${method} ${path}`).toBe(404);
    }
    const listed = (await (await mine.admin.get(`${API}/org/sso/providers`)).json()) as { items: { id: string }[] };
    expect(listed.items.map((item) => item.id)).toEqual([mine.providerId]);
  });

  it("answer what their descriptions declare", async () => {
    const org = await ssoOrg(harness);
    const domain = `shape-${org.domain}`;
    await matchesDescription("GET", "/org/domains", await org.admin.get(`${API}/org/domains`));
    const added = await org.admin.post(`${API}/org/domains`, { domain });
    await matchesDescription("POST", "/org/domains", added);
    await matchesDescription("GET", "/org/sso/domains", await org.admin.get(`${API}/org/sso/domains`));
    const providers = await org.admin.get(`${API}/org/sso/providers`);
    const copy = providers.clone();
    await matchesDescription("GET", "/org/sso/providers", providers);
    const base = ((await copy.json()) as { items: { base: string }[] }).items[0]?.base;
    await matchesDescription(
      "POST",
      "/org/sso/providers/:id/test",
      await org.admin.post(`${API}/org/sso/providers/${org.providerId}/test`),
    );
    await matchesDescription(
      "PUT",
      "/org/sso/providers/:id",
      await org.admin.put(`${API}/org/sso/providers/${org.providerId}`, {
        domains: [org.domain],
        base,
        kind: "oidc",
        config: { issuer: harness.oidc().issuer, clientId: "changed" },
      }),
    );
    const second = await org.admin.post(
      `${API}/org/sso/providers`,
      connectionBody(harness, "saml", `second-${org.providerId}`, [org.domain]),
    );
    await matchesDescription("POST", "/org/sso/providers", second);
    await matchesDescription(
      "DELETE",
      "/org/sso/providers/:id",
      await org.admin.delete(`${API}/org/sso/providers/second-${org.providerId}`),
    );
    await matchesDescription("DELETE", "/org/domains/:domain", await org.admin.delete(`${API}/org/domains/${domain}`));
  });
});
