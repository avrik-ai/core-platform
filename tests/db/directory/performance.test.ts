/**
 * SC-004 (005 task T068): in an org with 10,000 members and 1,000 teams, the members list's first page, a search, and
 * a team and role filter each answer in under 1 second at the 95th percentile. Run alone with `pnpm test:perf`.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { listMembers } from "../../../src/server/directory/members.ts";
import { migratedDatabase } from "../helpers.ts";
import { accessFor, builtInRole, createTestDirectory, type TestDirectory, worlds } from "./helpers.ts";

const p95 = (samples: number[]) => [...samples].sort((a, b) => a - b)[Math.floor(samples.length * 0.95)] as number;

describe("members list performance", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);
  let setup: TestDirectory;
  let context: { orgId: string; owner: Record<string, unknown>; teamId: string };

  beforeAll(async () => {
    setup = createTestDirectory(database());
    await setup.authz.syncBuiltIns();
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    const orgId = String(org.id);
    const tag = orgId.slice(-12);
    const q = (text: string, values: unknown[]) => database().query(text, values);
    await q(
      `insert into core_platform.users (id, email, name)
       select gen_random_uuid(), 'perf-' || g || '-' || $1 || '@example.com', 'Person ' || g from generate_series(1, 10000) g`,
      [tag],
    );
    await q(
      `insert into core_platform.org_members (id, org_id, user_id)
       select gen_random_uuid(), $1::uuid, id from core_platform.users where email like 'perf-%-' || $2 || '@example.com'`,
      [orgId, tag],
    );
    await q(
      `insert into core_platform.teams (id, org_id, name)
       select gen_random_uuid(), $1::uuid, 'Team ' || g from generate_series(1, 1000) g`,
      [orgId],
    );
    // Each person in two teams: 20,000 team memberships.
    await q(
      `with people as (select user_id, row_number() over (order by user_id) as n from core_platform.org_members where org_id = $1::uuid),
            numbered as (select id, row_number() over (order by id) as n from core_platform.teams where org_id = $1::uuid)
       insert into core_platform.team_members (id, team_id, org_id, user_id)
       select gen_random_uuid(), t.id, $1::uuid, p.user_id from people p
       join numbered t on t.n = (p.n % 1000) + 1 or t.n = ((p.n + 500) % 1000) + 1`,
      [orgId],
    );
    // A role for each person in one App: 10,000 assignments.
    await q(
      `insert into core_platform.role_assignments (id, org_id, role_id, principal_type, user_id, app_id)
       select gen_random_uuid(), $1::uuid, $2::uuid, 'user', user_id, $3::uuid
       from core_platform.org_members where org_id = $1::uuid and user_id <> $4::uuid`,
      [orgId, builtInRole("demo:viewer"), String(appA.id), String(user.id)],
    );
    const [team] = await q("select id from core_platform.teams where org_id = $1 order by name limit 1", [orgId]);
    context = { orgId, owner: user, teamId: String(team?.id) };
  }, 300_000);

  it("answers the first page, a search, and a team and role filter in under a second at p95 (SC-004)", async () => {
    const access = accessFor(setup, context.owner, context.orgId);
    const measure = async (input: Parameters<typeof listMembers>[1]) => {
      await listMembers(access, input);
      const samples: number[] = [];
      for (let i = 0; i < 20; i++) {
        const start = performance.now();
        const page = await listMembers(access, input);
        samples.push(performance.now() - start);
        expect(page.items.length).toBeGreaterThan(0);
      }
      return p95(samples);
    };
    const first = await measure({});
    const search = await measure({ q: "person 42" });
    const filtered = await measure({ teamId: context.teamId, roleId: builtInRole("demo:viewer") });
    console.log(
      `SC-004: members first page p95 ${first.toFixed(1)} ms, search p95 ${search.toFixed(1)} ms, team and role filter p95 ${filtered.toFixed(1)} ms`,
    );
    expect(first).toBeLessThan(1000);
    expect(search).toBeLessThan(1000);
    expect(filtered).toBeLessThan(1000);
  }, 300_000);
});
