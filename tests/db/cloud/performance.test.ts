/**
 * SC-009 (006 task T031): asking again for access a product already holds is answered in under 100 ms (p95), with no
 * new request to the provider. Run alone with `pnpm test:perf`, so other tests don't skew the timing.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { cloudAccess } from "../../../src/server/cloud/access.ts";
import { migratedDatabase } from "../helpers.ts";
import { cloudWorlds, connectAccount, createTestCloud, type TestCloud } from "./helpers.ts";

describe("reused cloud access (SC-009)", () => {
  const database = migratedDatabase();
  let setup: TestCloud;
  const worlds = cloudWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestCloud(database());
    await setup.authz.syncBuiltIns();
  });

  it("answers repeat requests in under 100 ms p95 without asking the provider again", async () => {
    const { ownerAccess, member, as, sales } = await worlds.org();
    const { summary } = await connectAccount(ownerAccess);
    const editor = await member([{ role: "demo:editor", app: sales.id }]);
    const access = as(editor, sales.id);
    const input = { accountId: summary.id, action: "demo:cloudaccount:deploy" };
    await cloudAccess(access, input);
    const before = setup.simulator.assumeCount;
    const times: number[] = [];
    for (let index = 0; index < 100; index++) {
      const started = performance.now();
      await cloudAccess(access, input);
      times.push(performance.now() - started);
    }
    times.sort((a, b) => a - b);
    const p95 = times[94] ?? Number.POSITIVE_INFINITY;
    console.log(`SC-009 reused access: p95 ${p95.toFixed(1)} ms, median ${(times[49] ?? 0).toFixed(1)} ms`);
    expect(setup.simulator.assumeCount).toBe(before);
    expect(p95).toBeLessThan(100);
  });
});
