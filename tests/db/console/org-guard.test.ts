/**
 * Requests from a page act in the page's org (feature 013, task T024, research R4; this replaces feature 007's
 * second-tab guard). A session request carrying `x-core-platform-org` acts in that org when the person may enter it,
 * whatever org another tab used last, and in no org otherwise, so a change from an old tab can't land in the wrong org.
 * Without the header, requests act in the session's last-used org, as before.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, createTestConsole, signedIn, type TestConsole, worlds } from "./helpers.ts";

describe("x-core-platform-org", () => {
  const database = migratedDatabase();
  const { make, assign } = worlds(database);
  let setup: TestConsole;

  beforeAll(async () => {
    setup = createTestConsole(database());
    await setup.cp.authz.syncBuiltIns();
  });

  async function member() {
    const current = await make.org();
    const other = await make.org();
    const stranger = await make.org();
    const { person, userId } = await signedIn(setup, [current.id, other.id]);
    await assign({ org: current.id, role: builtInRole("platform:org-owner"), user: userId });
    await assign({ org: other.id, role: builtInRole("platform:org-owner"), user: userId });
    return { person, current, other, stranger };
  }

  const routes = [
    "/api/core-platform/v1/authz/definition",
    "/api/core-platform/v1/org/members",
    "/api/core-platform/v1/me/orgs",
  ];

  it.each(routes)("answers %s for the org the header names, another of the person's orgs", async (path) => {
    const { person, other } = await member();
    const response = await person.get(`${BASE_URL}${path}`, { headers: { "x-core-platform-org": String(other.id) } });
    expect(response.status).toBe(200);
  });

  it.each(routes)("behaves as before on %s without the header, or with the current org", async (path) => {
    const { person, current } = await member();
    expect((await person.get(`${BASE_URL}${path}`)).status).toBe(200);
    const same = await person.get(`${BASE_URL}${path}`, { headers: { "x-core-platform-org": String(current.id) } });
    expect(same.status).toBe(200);
  });

  it("makes the change in the org the header names, not the session's last-used one", async () => {
    const { person, current, other } = await member();
    const response = await person.request(`${BASE_URL}/api/core-platform/v1/org/teams`, {
      method: "POST",
      json: { name: "Second tab team" },
      headers: { "x-core-platform-org": String(other.id) },
    });
    expect(response.status).toBe(201);
    const count = async (orgId: unknown) =>
      Number(
        (
          await database().query<{ n: string }>(
            "select count(*) as n from core_platform.teams where org_id = $1 and name = 'Second tab team'",
            [orgId],
          )
        )[0]?.n,
      );
    expect(await count(other.id)).toBe(1);
    expect(await count(current.id)).toBe(0);
  });

  it("changes nothing in any org when the header names one the person can't enter", async () => {
    const { person, current, stranger } = await member();
    const response = await person.request(`${BASE_URL}/api/core-platform/v1/org/teams`, {
      method: "POST",
      json: { name: "Refused team" },
      headers: { "x-core-platform-org": String(stranger.id) },
    });
    expect(response.status).toBe(404);
    const [row] = await database().query<{ n: string }>(
      "select count(*) as n from core_platform.teams where org_id in ($1, $2) and name = 'Refused team'",
      [current.id, stranger.id],
    );
    expect(Number(row?.n)).toBe(0);
  });
});
