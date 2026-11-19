/**
 * The address chooses the org (feature 013, task T023, FR-013, FR-015, research R4): a session request names its org
 * with `x-core-platform-org`, which chooses the request's org once the person may enter it. An org they can't enter is
 * no org, never a fallback to the one another tab used last, so its routes are not found. Credentials keep their own
 * org, and a request naming another one acts in none.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { createPersonalToken } from "../../../src/server/auth/admin.ts";
import { internalsOf } from "../../../src/server/auth/internals.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { builtInRole, createTestConsole, signedIn, type TestConsole } from "../console/helpers.ts";
import { factories, type Row } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";

const API = "/api/core-platform/v1";
const HEADER = "x-core-platform-org";

describe("the org a request names", () => {
  const database = migratedDatabase();
  const make = factories(database);
  let setup: TestConsole;
  let a: Row;
  let b: Row;
  let stranger: Row;
  let person: Awaited<ReturnType<typeof signedIn>>;

  beforeAll(async () => {
    setup = createTestConsole(database(), undefined, { orgMode: "multi" });
    await setup.cp.authz.syncBuiltIns();
    [a, b, stranger] = [await make.org({ name: "Alpha" }), await make.org({ name: "Beta" }), await make.org()];
    person = await signedIn(setup, [a.id, b.id]);
    for (const org of [a, b]) {
      await make.roleAssignment({
        org_id: org.id,
        role_id: builtInRole("platform:org-admin"),
        principal_type: "user",
        user_id: person.userId,
      });
    }
  });

  const settingsFor = (orgId?: unknown) =>
    person.person.request(`${API}/org/settings`, {
      method: "GET",
      ...(orgId === undefined ? {} : { headers: { [HEADER]: String(orgId) } }),
    });
  const nameOf = async (response: Response) => ((await response.json()) as { name: string }).name;

  it("acts in the org the request names, whichever org the session used last", async () => {
    // The session's last-used org is A (signedIn switched to the first org).
    expect(await nameOf(await settingsFor(b.id))).toBe("Beta");
    expect(await nameOf(await settingsFor(a.id))).toBe("Alpha");
    expect(await nameOf(await settingsFor(b.id))).toBe("Beta");
  });

  it("acts in the session's last-used org when the request names none", async () => {
    expect(await nameOf(await settingsFor())).toBe("Alpha");
  });

  it.each([
    ["an org the person isn't in", () => stranger.id],
    ["an org that doesn't exist", () => "0190d1a0-0000-7000-8000-00000000dead"],
    ["a value that isn't an org id", () => "not-an-org"],
  ])("is not found for %s, with no-store, never falling back", async (_name, orgId) => {
    const response = await settingsFor(orgId());
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(JSON.stringify(await response.json())).not.toContain("Alpha");
  });

  it("is not found for a removed org", async () => {
    const gone = await make.org({ name: "Gone" });
    const member = await signedIn(setup, [gone.id]);
    await database().query("update core_platform.orgs set removed_at = now() where id = $1", [gone.id]);
    const response = await member.person.request(`${API}/org/settings`, {
      method: "GET",
      headers: { [HEADER]: String(gone.id) },
    });
    expect(response.status).toBe(404);
  });

  it("never answers org_changed", async () => {
    for (const orgId of [a.id, b.id, stranger.id]) {
      const body = await (await settingsFor(orgId)).text();
      expect(body).not.toContain("org_changed");
    }
  });

  describe("with a personal token", () => {
    let token: string;
    beforeAll(async () => {
      token = (
        await createPersonalToken(
          { db: internalsOf(setup.cp.auth).environment.db, baseURL: BASE_URL },
          {
            userId: person.userId,
            orgId: String(a.id),
            name: "Header test",
            expiresAt: new Date(Date.now() + 86_400_000),
            viaSsoSession: false,
          },
        )
      ).token;
    });
    const withToken = (headers: Record<string, string> = {}) =>
      setup.cp.api.GET(
        new Request(`${BASE_URL}${API}/org/settings`, {
          headers: { authorization: `Bearer ${token}`, ...headers },
        }),
      );

    it("acts in the token's own org, with or without the header naming it", async () => {
      expect(await nameOf(await withToken())).toBe("Alpha");
      expect(await nameOf(await withToken({ [HEADER]: String(a.id) }))).toBe("Alpha");
    });

    it("is not found when the header names another org, even one the person is in", async () => {
      expect((await withToken({ [HEADER]: String(b.id) })).status).toBe(404);
    });
  });
});
