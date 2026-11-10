/**
 * US1: every page, action and API is checked on the server (004 task T022, FR-008, FR-011, FR-013, FR-014, FR-017,
 * SC-001). A denial, another org's resource and a missing resource look exactly the same.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { createServiceAccountKey } from "../../../src/server/auth/admin.ts";
import { authorizeRequest, createAccess } from "../../../src/server/authz/access.ts";
import { authzInternalsOf } from "../../../src/server/authz/internals.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  asUser,
  builtInRole,
  createTestAuthz,
  demoRule,
  project,
  storeSet,
  type TestAuthz,
  userIdentity,
  worlds,
} from "./helpers.ts";

const bearer = (key: string) =>
  new Request(`${BASE_URL}/api/demo/projects/p1`, { method: "DELETE", headers: { authorization: `Bearer ${key}` } });

async function body(response: Response) {
  return { status: response.status, headers: [...response.headers.entries()].sort(), text: await response.text() };
}

describe("enforcement", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestAuthz;
  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
  });
  const admin = () => ({ db: authzInternalsOf(setup.authz).db, baseURL: BASE_URL });

  it("answers a denial, another org's resource and a missing resource identically", async () => {
    const { org, appA, appB } = await world();
    const other = await make.app((await make.org()).id);
    const account = await make.serviceAccount(org.id);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), serviceAccount: account.id, app: appA.id });
    const { key } = await createServiceAccountKey(admin(), { serviceAccountId: String(account.id), name: "Reader" });

    const allowed = await authorizeRequest(setup.authz, bearer(key), "demo:project:read", project("p1", appA.id));
    expect(allowed).not.toBeInstanceOf(Response);
    const denied = await authorizeRequest(setup.authz, bearer(key), "demo:project:read", project("p1", appB.id));
    const otherOrg = await authorizeRequest(setup.authz, bearer(key), "demo:project:read", project("p1", other.id));
    const missing = await authorizeRequest(setup.authz, bearer(key), "demo:project:read", async () => null);
    const forbiddenAction = await authorizeRequest(
      setup.authz,
      bearer(key),
      "demo:project:delete",
      project("p1", appA.id),
    );
    const [a, b, c, d] = await Promise.all(
      [denied, otherOrg, missing, forbiddenAction].map((r) => body(r as Response)),
    );
    expect(a?.status).toBe(404);
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(d).toEqual(a);

    const access = createAccess(authzInternalsOf(setup.authz), userIdentity({ id: account.id }, org.id), {});
    await expect(access.authorize("demo:project:read", project("p1", other.id))).rejects.toThrow(
      /NEXT_HTTP_ERROR_FALLBACK;404/,
    );
  });

  it("treats a resource in another App than the request's as not found", async () => {
    const { org, user, appA, appB } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    expect(await asUser(setup.authz, user, org.id).check("demo:project:read", project("p1", appB.id))).toBe(true);
    expect(
      await asUser(setup.authz, user, org.id, { appId: String(appA.id) }).check(
        "demo:project:read",
        project("p1", appB.id),
      ),
    ).toBe(false);
    expect(
      await asUser(setup.authz, user, org.id, { appId: String(appA.id) }).check(
        "demo:project:read",
        project("p1", appA.id),
      ),
    ).toBe(true);
  });

  it("lets a matching Deny override every Allow, across org and App scopes", async () => {
    const { org, user, appA, appB } = await world();
    const allow = await storeSet(database, setup.authz, org.id, { rules: [demoRule({ actions: "all" })] });
    const deny = await storeSet(database, setup.authz, org.id, {
      rules: [demoRule({ effect: "deny", actions: ["demo:project:delete"] })],
    });
    // Allow for the whole org, deny in App A only.
    await assign({ org: org.id, role: allow.roleId as string, user: user.id });
    await assign({ org: org.id, role: deny.roleId as string, user: user.id, app: appA.id });
    const access = asUser(setup.authz, user, org.id);
    expect(await access.check("demo:project:delete", project("p1", appA.id))).toBe(false);
    expect(await access.check("demo:project:delete", project("p1", appB.id))).toBe(true);
    // Deny for the whole org beats an App-level Allow.
    const { org: org2, user: user2, appA: app2 } = await world();
    const allow2 = await storeSet(database, setup.authz, org2.id, { rules: [demoRule({ actions: "all" })] });
    const deny2 = await storeSet(database, setup.authz, org2.id, {
      rules: [demoRule({ effect: "deny", actions: ["demo:project:delete"] })],
    });
    await assign({ org: org2.id, role: allow2.roleId as string, user: user2.id, app: app2.id });
    await assign({ org: org2.id, role: deny2.roleId as string, user: user2.id });
    expect(await asUser(setup.authz, user2, org2.id).check("demo:project:delete", project("p1", app2.id))).toBe(false);
    expect(await asUser(setup.authz, user2, org2.id).check("demo:project:update", project("p1", app2.id))).toBe(true);
  });

  it("allows App-limited keys and personal tokens only inside their App", async () => {
    const { org, user, appA, appB } = await world();
    const account = await make.serviceAccount(org.id);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), serviceAccount: account.id });
    const { key } = await createServiceAccountKey(admin(), {
      serviceAccountId: String(account.id),
      appId: String(appA.id),
      name: "Limited",
    });
    expect(
      await authorizeRequest(setup.authz, bearer(key), "demo:project:read", project("p1", appA.id)),
    ).not.toBeInstanceOf(Response);
    expect(
      ((await authorizeRequest(setup.authz, bearer(key), "demo:project:read", project("p1", appB.id))) as Response)
        .status,
    ).toBe(404);
    // A personal token limited to App A, for a user with a whole-org role.
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    const token = asUser(setup.authz, user, org.id, { credentialAppId: String(appA.id), via: "personal_token" });
    expect(await token.check("demo:project:read", project("p1", appA.id))).toBe(true);
    expect(await token.check("demo:project:read", project("p1", appB.id))).toBe(false);
  });

  it("answers unauthenticated requests as unauthenticated, not as not found", async () => {
    const { appA } = await world();
    const response = (await authorizeRequest(
      setup.authz,
      new Request(`${BASE_URL}/api/demo/projects/p1`),
      "demo:project:read",
      project("p1", appA.id),
    )) as Response;
    expect(response.status).toBe(401);
  });

  it("leaves feature 003's identity paths without role checks", async () => {
    const { org } = await world();
    const account = await make.serviceAccount(org.id);
    const { key } = await createServiceAccountKey(admin(), { serviceAccountId: String(account.id), name: "No roles" });
    const exchanged = await setup.auth.apiHandler.POST(
      new Request(`${BASE_URL}/api/core-platform/v1/auth/token`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(exchanged.status).toBe(200);
  });
});
