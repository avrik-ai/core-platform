/**
 * The security screens' route in feature 007's contracts/http.md (task T082), after feature 012 moved domains, single
 * sign-on and SCIM to the enterprise edition: a caller without the action gets 404, the same as for a missing record,
 * and responses aren't cached. The org-changed answer has its own test (org-guard.test.ts). Calls go through apiCall,
 * which checks each answer against the route's description (feature 008, research R8).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { createPersonalToken } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { directoryInternalsOf } from "../../../src/server/directory/internals.ts";
import { apiCall } from "../api/call.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { builtInRole, createTestDirectory, type TestDirectory, worlds } from "../directory/helpers.ts";
import { migratedDatabase } from "../helpers.ts";

describe("console routes (contracts/http.md)", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);
  let setup: TestDirectory;

  beforeAll(async () => {
    setup = createTestDirectory(database());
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

  const call = async (token: string, path: string) =>
    (await apiCall(setup.directory.auth, "GET", path, { token })).response;

  it("serves the org tenant, and none of the routes the enterprise edition took (feature 012)", () => {
    const registered = new Set(directoryInternalsOf(setup.directory).routes.map((r) => `${r.method} ${r.path}`));
    expect(registered.has("GET /org/tenant")).toBe(true);
    for (const route of registered) expect(route).not.toMatch(/\/org\/(domains|sso|scim)/);
  });

  it("answers 404 with no-store without the action, and no-store on success", async () => {
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("platform:security-admin"), user: user.id });
    const denied = await call(await tokenFor(user.id, org.id), "/org/tenant");
    expect(denied.status).toBe(404);
    expect(denied.headers.get("cache-control")).toBe("no-store");

    const owner = await world();
    await assign({ org: owner.org.id, role: builtInRole("platform:org-owner"), user: owner.user.id });
    const allowed = await call(await tokenFor(owner.user.id, owner.org.id), "/org/tenant");
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("cache-control")).toBe("no-store");
  });
});
