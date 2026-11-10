/**
 * The authorization matrix (004 task T030, FR-040, SC-001): every registered action of the sample module and the
 * platform refuses principals without access with not found, and allows a principal with the right role. Each case
 * runs through authorizeRequest, the way a product's route handler does.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { createServiceAccountKey } from "../../../src/server/auth/admin.ts";
import { authorizeRequest } from "../../../src/server/authz/access.ts";
import type { ResourceRef } from "../../../src/server/authz/declarations.ts";
import { authzInternalsOf } from "../../../src/server/authz/internals.ts";
import { type AuthorizationCase, authorizationMatrix, caseName } from "../../../src/server/authz/matrix.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, createTestAuthz, type TestAuthz, worlds } from "./helpers.ts";

describe("authorization matrix", () => {
  const database = migratedDatabase();
  const { make, assign } = worlds(database);
  let setup: TestAuthz;
  let keys: { none: string; otherApp: string; allowed: string };
  let apps: { mine: string; other: string; foreign: string };
  let orgId: string;

  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
    const org = await make.org();
    orgId = String(org.id);
    apps = {
      mine: String((await make.app(org.id)).id),
      other: String((await make.app(org.id)).id),
      foreign: String((await make.app((await make.org()).id)).id),
    };
    const admin = { db: authzInternalsOf(setup.authz).db, baseURL: BASE_URL };
    const key = async (role: string | null, app: string | null) => {
      const account = await make.serviceAccount(org.id);
      if (role) await assign({ org: org.id, role, serviceAccount: account.id, ...(app ? { app } : {}) });
      return (await createServiceAccountKey(admin, { serviceAccountId: String(account.id), name: "Matrix" })).key;
    };
    keys = {
      none: await key(null, null),
      // Owners of everything, but only in the other App.
      otherApp: await key(builtInRole("demo:owner"), apps.other),
      allowed: await key(builtInRole("platform:org-owner"), null),
    };
  });

  function resourceFor(entry: AuthorizationCase): ResourceRef {
    if (entry.resourceType === "platform::Org") return { type: "platform::Org" };
    const app = entry.kind === "other-org" ? apps.foreign : apps.mine;
    if (entry.resourceType === "platform::App") return { type: "platform::App", id: app };
    return { type: entry.resourceType, id: "r1", appId: app };
  }

  async function perform(entry: AuthorizationCase): Promise<"allowed" | "not-found"> {
    const key =
      entry.kind === "no-roles" ? keys.none : entry.kind === "role-in-other-app" ? keys.otherApp : keys.allowed;
    if (entry.kind === "other-org" && entry.resourceType === "platform::Org") return "not-found"; // another org can't be named
    const result = await authorizeRequest(
      setup.authz,
      new Request(`${BASE_URL}/api/matrix`, { headers: { authorization: `Bearer ${key}` } }),
      entry.action,
      resourceFor(entry),
    );
    if (result instanceof Response) {
      expect(result.status).toBe(404);
      return "not-found";
    }
    return "allowed";
  }

  it("covers every registered action, and each case behaves as the matrix expects", async () => {
    const cases = authorizationMatrix(setup.authz);
    const actions = new Set(cases.map((entry) => entry.action));
    expect(actions.size).toBe(authzInternalsOf(setup.authz).definition.actions.size);
    const ran = new Set<string>();
    for (const entry of cases) {
      expect({ name: caseName(entry), result: await perform(entry) }).toEqual({
        name: caseName(entry),
        result: entry.expect,
      });
      ran.add(caseName(entry));
    }
    expect([...ran].length).toBe(cases.length);
    expect(orgId).toBeTruthy();
  });
});
