/**
 * One error shape and one paging shape (008 task T042, research R9, contracts/http.md "Common rules"):
 * - **Errors**: one request per layer (the top-level handler's 404 and 405, `unauthenticated`, each feature's
 *   dispatcher, a feature 404, a `refusal` 422, `org_changed`, `forbidden_origin` and the token endpoint's 401, 404 and
 *   429) answers an ErrorBody, and a sweep of every GET route checks that each error it answers is one.
 * - **Paging**: every list route answers `{ items, next }` and accepts `limit`; the paged ones honor it, and the ones
 *   with a fixed small bound answer `next: null`.
 * - **Assignments**: `/authz/assignments` pages with `limit`.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { describedRoutes } from "../../../src/server/api/describe.ts";
import { errorBody } from "../../../src/server/api/errors.ts";
import { createCorePlatformAudit } from "../../../src/server/audit/create-audit.ts";
import { createPersonalToken } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { createBackendCredential } from "../../../src/server/authz/backend-credentials.ts";
import { createCorePlatformKeys } from "../../../src/server/keys/create-keys.ts";
import { BASE_URL, browser } from "../auth/helpers.ts";
import { builtInRole, createTestCloud, type TestCloud, worlds } from "../cloud/helpers.ts";
import { migratedDatabase } from "../helpers.ts";

const PREFIX = "/api/core-platform/v1";
const MISSING = "00000000-0000-4000-8000-000000000009";
const PASSWORD = "correct horse battery staple";

/** The lists that page with a keyset cursor. */
const PAGED = [
  "GET /org/members",
  "GET /org/teams",
  "GET /apps",
  "GET /apps/:id/members",
  "GET /cloud/accounts",
  "GET /authz/assignments",
  "GET /service-accounts",
  "GET /audit",
];

/** The lists with a fixed small bound, or the whole of a small set: always `next: null`. */
const WHOLE = [
  "GET /authz/roles",
  "GET /authz/permission-sets",
  "GET /apps/:id/roles",
  "GET /apps/:id/people",
  "GET /apps/:id/modules",
  "GET /org/modules",
  "GET /org/domains",
  "GET /org/sso/domains",
  "GET /org/sso/providers",
  "GET /org/scim/tokens",
  "GET /cloud/usable",
  "GET /me/tokens",
  "GET /me/orgs",
  "GET /me/apps",
];

type Answer = { status: number; body: unknown; headers: Headers };

describe("the API's error and paging shapes", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestCloud;

  beforeAll(async () => {
    setup = createTestCloud(database());
    createCorePlatformKeys(setup.directory);
    createCorePlatformAudit(setup.directory);
    await setup.authz.syncBuiltIns();
  });

  const auth = () => setup.directory.auth;

  async function call(
    method: string,
    path: string,
    options: { token?: string; json?: unknown; headers?: Record<string, string> } = {},
  ): Promise<Answer> {
    const response = await auth().apiHandler[method as "GET"](
      new Request(`${BASE_URL}${PREFIX}${path}`, {
        method,
        headers: {
          ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
          ...(options.json === undefined ? {} : { "content-type": "application/json" }),
          ...options.headers,
        },
        ...(options.json === undefined || method === "GET" ? {} : { body: JSON.stringify(options.json) }),
      }),
    );
    return { status: response.status, body: await bodyOf(response), headers: response.headers };
  }

  async function bodyOf(response: Response): Promise<unknown> {
    const text = await response.text();
    return (response.headers.get("content-type") ?? "").includes("json") && text ? JSON.parse(text) : undefined;
  }

  const tokenFor = async (userId: unknown, orgId: unknown) =>
    (
      await createPersonalToken(
        { db: internalsOf(auth()).environment.db, baseURL: BASE_URL },
        {
          userId: String(userId),
          orgId: String(orgId),
          name: `Test ${Math.random()}`,
          expiresAt: new Date(Date.now() + 86_400_000),
          viaSsoSession: false,
        },
      )
    ).token;

  /** A verified person signed in with a browser, an Org Owner of the first org and a member of the rest. */
  async function signedIn(orgIds: unknown[]) {
    const email = `paging-${process.pid}-${Math.random().toString(36).slice(2)}@example.com`;
    const person = browser(auth());
    await person.post("/sign-up/email", { email, password: PASSWORD });
    const [user] = await database().query<{ id: string }>("select id from core_platform.users where email = $1", [
      email,
    ]);
    for (const orgId of orgIds) await make.orgMember(orgId, user?.id);
    await assign({ org: orgIds[0], role: builtInRole("platform:org-owner"), user: user?.id });
    await person.get(setup.mail.lastTo(email)?.links[0] ?? "");
    await person.post("/core-platform/switch-org", { orgId: orgIds[0] });
    const get = async (path: string, headers: Record<string, string> = {}): Promise<Answer> => {
      const response = await person.get(`${BASE_URL}${PREFIX}${path}`, { headers });
      return { status: response.status, body: await bodyOf(response), headers: response.headers };
    };
    return { person, get, userId: String(user?.id) };
  }

  /** An org whose Org Owner has a personal token, with two Apps. */
  async function owned() {
    const { org, user, appA, appB } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    return { org, owner: user, appA, appB, token: await tokenFor(user.id, org.id) };
  }

  const expectErrorBody = (answer: Answer, code: string, label: string) => {
    expect(answer.body, label).toMatchObject({ error: code, message: expect.any(String) });
    const parsed = errorBody.safeParse(answer.body);
    expect(parsed.success, `${label}: ${JSON.stringify(answer.body)}`).toBe(true);
    expect((answer.body as Record<string, unknown>).code, `${label} has no duplicate code`).toBeUndefined();
  };

  describe("errors", () => {
    it("answers the top-level handler's 404 and 405 as ErrorBody", async () => {
      expectErrorBody(await call("GET", "/nowhere"), "not_found", "GET /nowhere");
      const wrong = await call("GET", "/auth/token");
      expect(wrong.status).toBe(405);
      expectErrorBody(wrong, "method_not_allowed", "GET /auth/token");
    });

    it("answers each feature dispatcher's 404 and 405 as ErrorBody", async () => {
      for (const path of [
        "/authz/nowhere",
        "/org/nowhere",
        "/cloud/nowhere",
        "/service-accounts/x/y/z",
        "/audit/x/y",
      ]) {
        const answer = await call("GET", path);
        expect(answer.status, path).toBe(404);
        expectErrorBody(answer, "not_found", path);
        expect(answer.headers.get("cache-control"), path).toBe("no-store");
      }
      for (const [method, path] of [
        ["DELETE", "/authz/definition"],
        ["DELETE", "/org/members"],
        ["DELETE", "/cloud/accounts"],
        ["PUT", "/service-accounts"],
        ["DELETE", "/audit/retention"],
      ] as const) {
        const answer = await call(method, path);
        expect(answer.status, `${method} ${path}`).toBe(405);
        expectErrorBody(answer, "method_not_allowed", `${method} ${path}`);
      }
    });

    it("answers 401 unauthenticated with WWW-Authenticate from every feature", async () => {
      for (const path of [
        "/authz/definition",
        "/authz/bundles/x",
        "/org/members",
        "/me/profile",
        "/cloud/accounts",
        "/service-accounts",
        "/audit",
      ]) {
        const answer = await call("GET", path);
        expect(answer.status, path).toBe(401);
        expectErrorBody(answer, "unauthenticated", path);
        expect(answer.headers.get("www-authenticate"), path).toBe('Bearer realm="core-platform"');
      }
    });

    it("answers a feature's 404 and a refusal's 422 as ErrorBody", async () => {
      const { token } = await owned();
      for (const path of [`/apps/${MISSING}`, `/authz/roles/${MISSING}`, `/cloud/accounts/${MISSING}`]) {
        const answer = await call("GET", path, { token });
        expect(answer.status, path).toBe(404);
        expectErrorBody(answer, "not_found", path);
      }
      const invalid = await call("POST", "/authz/roles", { token, json: { name: "", scope: "org" } });
      expect(invalid.status).toBe(422);
      expectErrorBody(invalid, "invalid", "POST /authz/roles");
      expect(invalid.body).toMatchObject({ problems: [expect.any(String)] });
      const notJson = await call("POST", "/org/teams", { token, headers: { "content-type": "application/json" } });
      expect(notJson.status).toBe(422);
      expectErrorBody(notJson, "invalid", "POST /org/teams without a body");
    });

    it("answers /authz/decisions' problems by index, with a message", async () => {
      expectErrorBody(await call("POST", "/authz/decisions", { json: { records: [] } }), "unauthenticated", "no key");
      const { key } = await createBackendCredential(database().db as never, { name: `Backend ${Math.random()}` });
      for (const records of [[], [{ id: "not-a-record" }]]) {
        const answer = await call("POST", "/authz/decisions", { token: key, json: { records } });
        expect(answer.status).toBe(422);
        expect(answer.body).toMatchObject({
          error: "invalid",
          message: expect.any(String),
          problems: [{ index: expect.any(Number), reason: expect.any(String) }],
        });
        expect(errorBody.safeParse(answer.body).success).toBe(true);
      }
    });

    it("answers org_changed and forbidden_origin as ErrorBody", async () => {
      const current = await make.org();
      const other = await make.org();
      const { person, get } = await signedIn([current.id, other.id]);
      for (const path of ["/authz/definition", "/org/members", "/me/orgs", "/service-accounts", "/audit"]) {
        const answer = await get(path, { "x-core-platform-org": String(other.id) });
        expect(answer.status, path).toBe(409);
        expectErrorBody(answer, "org_changed", path);
      }
      const response = await person.request(`${BASE_URL}${PREFIX}/org/teams`, {
        method: "POST",
        json: { name: "Cross-site" },
        headers: { origin: "https://elsewhere.example.com" },
      });
      expect(response.status).toBe(403);
      expectErrorBody(
        { status: 403, body: await response.json(), headers: response.headers },
        "forbidden_origin",
        "a cross-site POST",
      );
    });

    it("answers the token endpoint's 401, 404 and 429 as ErrorBody, with Retry-After", async () => {
      const { token } = await owned();
      const ip = `10.250.${process.pid % 250}.77`;
      const post = (options: { token?: string; json?: unknown } = {}) =>
        call("POST", "/auth/token", { ...options, json: options.json ?? {}, headers: { "x-forwarded-for": ip } });

      const unauthenticated = await post();
      expect(unauthenticated.status).toBe(401);
      expectErrorBody(unauthenticated, "unauthenticated", "POST /auth/token without a credential");
      expect(unauthenticated.headers.get("www-authenticate")).toBe('Bearer realm="core-platform"');

      const missing = await post({ token, json: { appId: MISSING } });
      expect(missing.status).toBe(404);
      expectErrorBody(missing, "not_found", "POST /auth/token for a missing App");

      let limited: Answer | undefined;
      for (let attempt = 0; attempt < 70 && !limited; attempt++) {
        const answer = await post();
        if (answer.status === 429) limited = answer;
      }
      expect(limited, "the token endpoint limits a source").toBeDefined();
      if (!limited) return;
      expectErrorBody(limited, "rate_limited", "the token endpoint's 429");
      const retryAfter = (limited.body as { retryAfter: number }).retryAfter;
      expect(retryAfter).toBeGreaterThan(0);
      expect(limited.headers.get("retry-after")).toBe(String(retryAfter));
      expect(limited.headers.get("x-retry-after")).toBeNull();
    });

    it("answers every GET route's errors as ErrorBody, and never a bare array", async () => {
      const { org, owner, appA, token } = await owned();
      const { get } = await signedIn([org.id]);
      const ids: Record<string, string> = {
        id: String(appA.id),
        userId: String(owner.id),
        moduleId: "demo",
        orgId: String(org.id),
      };
      const checked: string[] = [];
      for (const route of describedRoutes(auth())) {
        if (route.method !== "GET" || route.path.startsWith("/scim/")) continue;
        const path = route.path.replace(/:(\w+)/g, (_, name: string) => ids[name] ?? MISSING);
        for (const answer of [await call("GET", path, { token }), await get(path)]) {
          const label = `GET ${route.path} (${answer.status})`;
          if (answer.status >= 400) {
            expect(errorBody.safeParse(answer.body).success, `${label}: ${JSON.stringify(answer.body)}`).toBe(true);
          } else if (answer.body !== undefined) {
            expect(Array.isArray(answer.body), label).toBe(false);
            if (answer.body && typeof answer.body === "object" && "items" in answer.body) {
              expect([...PAGED, ...WHOLE], `${label} is a list this test knows`).toContain(`GET ${route.path}`);
              expect(answer.body, label).toHaveProperty("next");
            }
          }
        }
        checked.push(route.path);
      }
      expect(checked.length).toBeGreaterThan(40);
    });
  });

  describe("paging", () => {
    it("serves every list this test knows", () => {
      const served = new Set(describedRoutes(auth()).map((route) => `${route.method} ${route.path}`));
      for (const key of [...PAGED, ...WHOLE]) expect(served.has(key), key).toBe(true);
    });

    it("answers { items, next: null } from the lists with a small bound, with or without limit", async () => {
      const { org, appA, token } = await owned();
      const { get } = await signedIn([org.id]);
      const queries: Record<string, string> = {
        "GET /cloud/usable": `action=demo:cloudaccount:deploy&app=${appA.id}`,
      };
      for (const key of WHOLE) {
        const path = key.slice(4).replace(":id", String(appA.id));
        for (const limit of ["", "limit=1"]) {
          const query = [queries[key], limit].filter(Boolean).join("&");
          const url = query ? `${path}?${query}` : path;
          const answer = key === "GET /me/tokens" ? await get(url) : await call("GET", url, { token });
          expect(answer.status, url).toBe(200);
          expect(answer.body, url).toMatchObject({ items: expect.any(Array), next: null });
        }
      }
    });

    it("pages every keyset list with limit and cursor, without repeating or skipping", async () => {
      // The audit log's window ends before this test's own requests, which record decisions as it pages.
      const to = new Date(Date.now() - 30_000).toISOString();
      const { org, appA, token } = await owned();
      for (let index = 0; index < 3; index++) {
        const person = await make.user();
        await make.orgMember(org.id, person.id);
        await assign({ org: org.id, role: builtInRole("platform:app-admin"), user: person.id, app: appA.id });
        await make.team(org.id);
        await make.app(org.id);
        await make.cloudAccount(org.id, { status: "connected" });
        await make.serviceAccount(org.id);
        await make.audit({ org_id: org.id, at: new Date(Date.now() - 60_000) });
      }
      for (const key of PAGED) {
        const path = key.slice(4).replace(":id", String(appA.id));
        const filter = key === "GET /audit" ? `&to=${encodeURIComponent(to)}` : "";
        const seen: string[] = [];
        let cursor: string | null = null;
        let pages = 0;
        do {
          const query = `?limit=2${filter}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
          const answer = await call("GET", `${path}${query}`, { token });
          expect(answer.status, `${key}${query}`).toBe(200);
          const page = answer.body as { items: unknown[]; next: string | null };
          expect(page, key).toMatchObject({ items: expect.any(Array) });
          expect(page.items.length, key).toBeLessThanOrEqual(2);
          if (page.next !== null) expect(page.items.length, key).toBe(2);
          seen.push(...page.items.map((item) => JSON.stringify(item)));
          cursor = page.next;
          pages++;
        } while (cursor && pages < 50);
        expect(pages, `${key} took more than one page`).toBeGreaterThan(1);
        expect(new Set(seen).size, `${key} repeats nothing`).toBe(seen.length);
        const whole = await call("GET", `${path}?limit=100${filter}`, { token });
        expect((whole.body as { items: unknown[] }).items.length, `${key} skips nothing`).toBe(seen.length);
      }
    });

    it("pages /authz/assignments with limit, 25 by default", async () => {
      const { org, appA, token } = await owned();
      for (let index = 0; index < 27; index++) {
        const person = await make.user();
        await make.orgMember(org.id, person.id);
        await assign({ org: org.id, role: builtInRole("platform:app-admin"), user: person.id, app: appA.id });
      }
      const first = await call("GET", "/authz/assignments", { token });
      const page = first.body as { items: { id: string }[]; next: string | null };
      expect(page.items).toHaveLength(25);
      expect(page.next).toEqual(expect.any(String));
      const small = await call("GET", "/authz/assignments?limit=3", { token });
      const three = small.body as { items: { id: string }[]; next: string | null };
      expect(three.items.map((item) => item.id)).toEqual(page.items.slice(0, 3).map((item) => item.id));
      const rest = await call("GET", `/authz/assignments?limit=100&cursor=${three.next}`, { token });
      const after = rest.body as { items: { id: string }[]; next: string | null };
      expect(after.next).toBeNull();
      expect(three.items.length + after.items.length).toBe(28);
      const tooMany = await call("GET", "/authz/assignments?limit=500", { token });
      expect((tooMany.body as { items: unknown[] }).items).toHaveLength(28);
    });
  });
});
