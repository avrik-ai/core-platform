/**
 * Every route in feature 007's contracts/http.md (task T082): a caller without the action gets 404, the same as for a
 * missing record; a cross-site request with a session cookie is refused; responses aren't cached; and each mutating
 * route writes its audit action in the same transaction as its change, so a failed audit write leaves nothing changed.
 * The org-changed answer has its own test (org-guard.test.ts), as does the accent field (org-accent.test.ts). Calls go
 * through apiCall, which checks each answer against the route's description (feature 008, research R8).
 */
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPersonalToken } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { resolveOutboundHostsWith } from "../../../src/server/auth/outbound.ts";
import { directoryInternalsOf } from "../../../src/server/directory/internals.ts";
import { apiCall } from "../api/call.ts";
import { BASE_URL, browser } from "../auth/helpers.ts";
import { auditActions, builtInRole, createTestDirectory, type TestDirectory, worlds } from "../directory/helpers.ts";
import { migratedDatabase } from "../helpers.ts";

const ISSUER = "https://idp.routes.example";
const server = setupServer(
  http.get(`${ISSUER}/.well-known/openid-configuration`, () =>
    HttpResponse.json({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/authorize`,
      token_endpoint: `${ISSUER}/token`,
      jwks_uri: `${ISSUER}/jwks`,
    }),
  ),
  http.get(`${ISSUER}/jwks`, () => HttpResponse.json({ keys: [{ kty: "RSA", kid: "1" }] })),
);

/** contracts/http.md, with the action each needs. */
const CONTRACT = [
  ["GET /org/domains", "platform:org:manage"],
  ["POST /org/domains", "platform:org:manage"],
  ["POST /org/domains/:domain/verify", "platform:org:manage"],
  ["DELETE /org/domains/:domain", "platform:org:manage"],
  ["GET /org/tenant", "platform:org:manage"],
  ["GET /org/sso/providers", "platform:sso:manage"],
  ["GET /org/sso/domains", "platform:sso:manage"],
  ["POST /org/sso/providers", "platform:sso:manage"],
  ["PUT /org/sso/providers/:id", "platform:sso:manage"],
  ["DELETE /org/sso/providers/:id", "platform:sso:manage"],
  ["POST /org/sso/providers/:id/test", "platform:sso:manage"],
  ["PUT /org/domains/:domain/sso-required", "platform:sso:manage"],
  ["GET /org/scim/tokens", "platform:sso:manage"],
  ["POST /org/scim/tokens", "platform:sso:manage"],
  ["DELETE /org/scim/tokens/:id", "platform:sso:manage"],
] as const;

/** A role holding the other action only, so each 404 is about the action and not about membership. */
const ROLE_WITHOUT: Record<string, string> = {
  "platform:org:manage": "platform:security-admin",
  "platform:sso:manage": "platform:user-admin",
};

describe("console routes (contracts/http.md)", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);
  let setup: TestDirectory;

  beforeAll(async () => {
    server.listen();
    // The mocked identity provider's name: a public address, as outbound requests require.
    resolveOutboundHostsWith(async () => ["93.184.216.34"]);
    setup = createTestDirectory(database());
    await setup.authz.syncBuiltIns();
  });
  afterAll(() => {
    server.close();
    resolveOutboundHostsWith(null);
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

  const call = async (token: string, method: string, path: string, json?: unknown) =>
    (await apiCall(setup.directory.auth, method, path, { token, ...(json === undefined ? {} : { json }) })).response;

  const pathOf = (route: string, domain = "routes.example.test") =>
    route.replace(":domain", encodeURIComponent(domain)).replace(":id", "x");

  it("registers every contract route", () => {
    const registered = new Set(directoryInternalsOf(setup.directory).routes.map((r) => `${r.method} ${r.path}`));
    for (const [route] of CONTRACT) expect(registered.has(route), route).toBe(true);
  });

  it("answers 404 with no-store to a member holding the other security action, on every route", async () => {
    for (const [route, action] of CONTRACT) {
      const { org, user } = await world();
      await assign({ org: org.id, role: builtInRole(ROLE_WITHOUT[action] ?? ""), user: user.id });
      const token = await tokenFor(user.id, org.id);
      const [method = "GET", path = "/"] = route.split(" ");
      const response = await call(token, method, pathOf(path), method === "GET" ? undefined : {});
      expect(response.status, route).toBe(404);
      expect(response.headers.get("cache-control"), route).toBe("no-store");
    }
  });

  it("answers with no-store on success too", async () => {
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    const token = await tokenFor(user.id, org.id);
    for (const path of ["/org/domains", "/org/tenant", "/org/sso/providers", "/org/sso/domains", "/org/scim/tokens"]) {
      const response = await call(token, "GET", path);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("cache-control"), path).toBe("no-store");
    }
  });

  it("refuses a cross-site request that carries a session cookie", async () => {
    const email = `routes-cross-${Date.now()}@example.com`;
    const person = browser(setup.directory.auth);
    await person.post("/sign-up/email", { email, password: "correct horse battery staple", name: "Cross" });
    await person.get(setup.mail.lastTo(email)?.links[0] ?? "");
    for (const [path, method] of [
      ["/api/core-platform/v1/org/domains", "POST"],
      ["/api/core-platform/v1/org/scim/tokens", "POST"],
      ["/api/core-platform/v1/org/sso/providers/x", "DELETE"],
    ] as const) {
      const evil = await person.request(path, {
        method,
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: "{}",
      });
      expect(evil.status, `${method} ${path}`).toBe(403);
    }
  });

  it("records each mutating route's audit action", async () => {
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    const token = await tokenFor(user.id, org.id);
    const ok = async (method: string, path: string, json?: unknown) => {
      const response = await call(token, method, path, json);
      expect(
        response.status,
        `${method} ${path}: ${response.status === 500 ? "" : await response.clone().text()}`,
      ).toBeLessThan(300);
      return response.status === 204 ? null : ((await response.json()) as Record<string, unknown>);
    };
    const domain = `audit-${Date.now()}.example.test`;
    const encoded = encodeURIComponent(domain);
    await ok("POST", "/org/domains", { domain });
    // The verify route asks DNS, which a test can't answer; the function's own test covers its audit record.
    await database().query("update core_platform.org_domains set verified_at = now() where domain = $1", [domain]);
    const id = `routes-${Date.now()}`;
    const added = (await ok("POST", "/org/sso/providers", {
      id,
      domains: [domain],
      kind: "oidc",
      config: { issuer: ISSUER, clientId: "client", clientSecret: "secret" },
    })) as { items: { base: string }[] };
    await ok("PUT", `/org/sso/providers/${id}`, {
      domains: [domain],
      kind: "oidc",
      config: { issuer: ISSUER, clientId: "client-2" },
      base: added.items[0]?.base,
    });
    await ok("POST", `/org/sso/providers/${id}/test`, {});
    await ok("PUT", `/org/domains/${encoded}/sso-required`, { required: false });
    // SCIM tokens need a verified domain (SCIM manages only the org's domains), so before the domain goes.
    const token2 = (await ok("POST", "/org/scim/tokens", { name: "Routes" })) as { id: string };
    await ok("DELETE", `/org/scim/tokens/${token2.id}`);
    await ok("DELETE", `/org/sso/providers/${id}`);
    await ok("DELETE", `/org/domains/${encoded}`);

    const actions = new Set(await auditActions(database, org.id));
    for (const action of [
      "platform:sso:domain-added",
      "platform:sso:provider-added",
      "platform:sso:provider-updated",
      "platform:sso:required-changed",
      "platform:sso:provider-removed",
      "platform:sso:domain-removed",
      "platform:scim:token-created",
      "platform:scim:token-revoked",
    ]) {
      expect(actions.has(action), action).toBe(true);
    }
    const rows = await database().query<{ actor_id: string }>(
      "select actor_id from core_platform.audit_log where org_id = $1 and kind = 'admin_change' and actor_type = 'user'",
      [org.id],
    );
    expect(rows.length).toBeGreaterThanOrEqual(8);
    expect(rows.every((row) => row.actor_id === user.id)).toBe(true);
  });

  it("writes the audit record in the change's transaction: when it fails, nothing changes", async () => {
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    const token = await tokenFor(user.id, org.id);
    // Fails this org's change records, as a broken constraint would. Authorization decisions are audited too, and a
    // failed decision record refuses the request, so those still go through.
    await database().query(`
      create or replace function core_platform.test_fail_audit() returns trigger language plpgsql as $$
      begin
        if new.org_id = '${String(org.id)}' and new.kind = 'admin_change' then
          raise exception 'audit write failed';
        end if;
        return new;
      end $$;
      create trigger test_fail_audit before insert on core_platform.audit_log
        for each row execute function core_platform.test_fail_audit();
    `);
    try {
      const domain = `atomic-${Date.now()}.example.test`;
      expect((await call(token, "POST", "/org/domains", { domain })).status).toBeGreaterThanOrEqual(500);
      const domains = await database().query("select 1 from core_platform.org_domains where domain = $1", [domain]);
      expect(domains).toEqual([]);

      // A SCIM token needs a verified domain, added here without a record, as the domain test above shows can't happen
      // through the route.
      await database().query(
        "insert into core_platform.org_domains (id, org_id, domain, verification_token, verified_at) values (gen_random_uuid(), $1, $2, 'token-atomic-domain', now())",
        [org.id, `verified-${domain}`],
      );
      expect((await call(token, "POST", "/org/scim/tokens", { name: "Atomic" })).status).toBeGreaterThanOrEqual(500);
      const tokens = await database().query("select 1 from core_platform.scim_tokens where org_id = $1", [org.id]);
      expect(tokens).toEqual([]);
    } finally {
      await database().query(`
        drop trigger test_fail_audit on core_platform.audit_log;
        drop function core_platform.test_fail_audit();
      `);
    }
  });
});
