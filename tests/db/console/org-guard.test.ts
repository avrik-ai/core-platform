/**
 * The second-tab guard (feature 007, task T048, research R5): a session request carrying `x-core-platform-org` for
 * another org than the session's current one answers 409 org_changed and changes nothing. Without the header, or with
 * the current org, requests behave as before.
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
    const { person, userId } = await signedIn(setup, [current.id, other.id]);
    await assign({ org: current.id, role: builtInRole("platform:org-owner"), user: userId });
    return { person, current, other };
  }

  const routes = [
    "/api/core-platform/v1/authz/definition",
    "/api/core-platform/v1/org/members",
    "/api/core-platform/v1/me/orgs",
  ];

  it.each(routes)("answers 409 org_changed on %s when the header names another org", async (path) => {
    const { person, other } = await member();
    const response = await person.get(`${BASE_URL}${path}`, { headers: { "x-core-platform-org": String(other.id) } });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "org_changed", message: expect.any(String) });
  });

  it.each(routes)("behaves as before on %s without the header, or with the current org", async (path) => {
    const { person, current } = await member();
    expect((await person.get(`${BASE_URL}${path}`)).status).toBe(200);
    const same = await person.get(`${BASE_URL}${path}`, { headers: { "x-core-platform-org": String(current.id) } });
    expect(same.status).toBe(200);
  });

  it("changes nothing when refused", async () => {
    const { person, current, other } = await member();
    const response = await person.request(`${BASE_URL}/api/core-platform/v1/org/teams`, {
      method: "POST",
      json: { name: "Refused team" },
      headers: { "x-core-platform-org": String(other.id) },
    });
    expect(response.status).toBe(409);
    const [count] = await database().query<{ n: string }>(
      "select count(*) as n from core_platform.teams where org_id = $1 and name = 'Refused team'",
      [current.id],
    );
    expect(Number(count?.n)).toBe(0);
  });
});
