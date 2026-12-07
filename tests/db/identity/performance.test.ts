/**
 * SCIM at scale: users and groups of up to 1,000 members through the SCIM API against real Postgres, with the rate limit
 * in force, so the client paces itself under 1,200 requests a minute, as an identity provider does. It retries the 409s
 * the plugin answers when overlapping groups change at once, as the plugin asks, up to 5 times; the time includes them.
 * Requests other than group writes answer within 500 ms at p95. Then, against the synced org, group writes sent one at a
 * time answer within 500 ms plus 2 ms a member at p95, since `@better-auth/scim` writes each member's state in turn. Run
 * alone, with `pnpm test:perf`, so other tests don't skew the timing.
 *
 * `SCIM_SCALE=full` syncs 10,000 users and 500 groups, in under 15 minutes. Otherwise it's 2,000 and 40.
 */
import { describe, expect, it } from "vitest";

import { migratedDatabase } from "../helpers.ts";
import { ssoHarness } from "./harness.ts";
import type { ScimResult } from "./scim-client.ts";
import { scimOrg } from "./scim-org.ts";

const FULL = process.env.SCIM_SCALE === "full";
const USERS = FULL ? 10_000 : 2_000;
const GROUPS = FULL ? 500 : 40;
const SYNC_MINUTES = FULL ? 15 : 4;
const MAX_MEMBERS = 1_000;
/** Just under the limit of 1,200 a minute. */
const PER_MINUTE = 1_150;
const IN_FLIGHT = 8;
const MAX_ATTEMPTS = 5;
/** Group writes sent one at a time after the sync, of sizes spread over 1 to MAX_MEMBERS. */
const SINGLE_GROUPS = 40;
const BUDGET_MS = 500;
const PER_MEMBER_MS = 2;
const retries = { count: 0 };

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
}

/** When the next request may start. */
const pace = { next: 0 };

/**
 * Runs `jobs` with at most IN_FLIGHT at once, each starting at least the pace's interval after the one before. After a
 * stall it carries on at the same pace: catching up in a burst would go over the limit.
 */
async function paced(jobs: (() => Promise<ScimResult>)[], latencies: number[]) {
  const interval = 60_000 / PER_MINUTE;
  let next = 0;
  const failures: string[] = [];
  async function worker() {
    while (next < jobs.length) {
      const index = next++;
      const due = Math.max(pace.next, performance.now());
      pace.next = due + interval;
      const wait = due - performance.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      let result: ScimResult;
      // The plugin answers 409 when overlapping groups change at once, and asks for the request again. Like an identity
      // provider, the test backs off exponentially with jitter: requests that collided and retried after the same wait
      // would collide again.
      for (let attempt = 1; ; attempt++) {
        const began = performance.now();
        result = await (jobs[index] as () => Promise<ScimResult>)();
        latencies.push(performance.now() - began);
        if (result.status !== 409 || attempt === MAX_ATTEMPTS) break;
        retries.count++;
        const backoff = 100 * 2 ** attempt;
        await new Promise((resolve) => setTimeout(resolve, backoff / 2 + Math.random() * backoff));
      }
      if (result.status >= 300) failures.push(`${result.status} ${JSON.stringify(result.body).slice(0, 200)}`);
    }
  }
  await Promise.all(Array.from({ length: IN_FLIGHT }, worker));
  return failures;
}

describe("SCIM at scale", () => {
  const database = migratedDatabase();
  const harness = ssoHarness(database);

  it(
    `provisions ${USERS} users and ${GROUPS} groups in under ${SYNC_MINUTES} minutes, within each request's budget at p95`,
    async () => {
      const org = await scimOrg(harness);
      const userLatencies: number[] = [];
      const groupLatencies: number[] = [];
      const ids: string[] = new Array(USERS);
      const start = performance.now();

      const userFailures = await paced(
        Array.from({ length: USERS }, (_, index) => async () => {
          const result = await org.client.createUser(org.mail(`person-${index}`));
          ids[index] = String(result.body.id);
          return result;
        }),
        userLatencies,
      );

      // Groups of 1 to 1,000 members, about 500 on average.
      const groupFailures = await paced(
        Array.from({ length: GROUPS }, (_, group) => () => {
          const size = 1 + ((group * 7919) % MAX_MEMBERS);
          const first = (group * 97) % (USERS - size);
          return org.client.createGroup(`Group ${group}`, ids.slice(first, first + size));
        }),
        groupLatencies,
      );
      const elapsed = performance.now() - start;

      // Group writes one at a time: what each costs without overlapping writes waiting on the same people.
      const overBudget: number[] = [];
      const singleFailures: string[] = [];
      for (let group = 0; group < SINGLE_GROUPS; group++) {
        const size = 1 + Math.floor((group * (MAX_MEMBERS - 1)) / (SINGLE_GROUPS - 1));
        const first = (group * 211) % (USERS - size);
        const began = performance.now();
        const result = await org.client.createGroup(`Single ${group}`, ids.slice(first, first + size));
        overBudget.push(performance.now() - began - PER_MEMBER_MS * size);
        if (result.status >= 300) singleFailures.push(`${result.status} ${JSON.stringify(result.body).slice(0, 200)}`);
      }

      const [members] = await database().query<{ n: string }>(
        "select count(*) as n from core_platform.org_members where org_id = $1 and managed_by is not null",
        [org.orgId],
      );
      const [teams] = await database().query<{ n: string; memberships: string }>(
        `select count(distinct t.id) as n, count(m.id) as memberships from core_platform.teams t
       left join core_platform.team_members m on m.team_id = t.id
       where t.org_id = $1 and t.managed_by is not null`,
        [org.orgId],
      );
      const expectedMemberships = [
        ...Array.from({ length: GROUPS }, (_, group) => 1 + ((group * 7919) % MAX_MEMBERS)),
        ...Array.from(
          { length: SINGLE_GROUPS },
          (_, group) => 1 + Math.floor((group * (MAX_MEMBERS - 1)) / (SINGLE_GROUPS - 1)),
        ),
      ].reduce((sum, size) => sum + size, 0);
      const requests = userLatencies.length + groupLatencies.length;
      const usersP95 = percentile(userLatencies, 95);
      const singleP95 = percentile(overBudget, 95);
      console.log(
        `SCIM at scale: ${requests} requests in ${(elapsed / 60_000).toFixed(1)} min, ${retries.count} retried after a ` +
          `409; users p95 ${usersP95.toFixed(0)} ms; groups during the sync p50 ` +
          `${percentile(groupLatencies, 50).toFixed(0)} ms, p95 ${percentile(groupLatencies, 95).toFixed(0)} ms; ` +
          `groups one at a time p95 ${singleP95.toFixed(0)} ms beyond ${PER_MEMBER_MS} ms a member`,
      );
      expect(userFailures.slice(0, 5)).toEqual([]);
      expect(groupFailures.slice(0, 5)).toEqual([]);
      expect(singleFailures.slice(0, 5)).toEqual([]);
      expect(Number(members?.n)).toBe(USERS);
      expect(Number(teams?.n)).toBe(GROUPS + SINGLE_GROUPS);
      expect(Number(teams?.memberships)).toBe(expectedMemberships);
      expect(elapsed).toBeLessThan(SYNC_MINUTES * 60_000);
      expect(usersP95).toBeLessThan(BUDGET_MS);
      expect(singleP95).toBeLessThan(BUDGET_MS);
    },
    20 * 60_000,
  );
});
