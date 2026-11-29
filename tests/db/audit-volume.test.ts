/** SC-005: with 1 million audit records, the newest 100 for an org and time range return in under 1 second. */
import { describe, expect, it } from "vitest";

import { migratedDatabase } from "./helpers.ts";

const ROWS = 1_000_000;
const ORGS = 20;

describe("audit retrieval at volume (FR-017, SC-005)", () => {
  const database = migratedDatabase();
  let org = "";
  let actor = "";

  async function timed(sql: string, values: unknown[]) {
    const started = performance.now();
    const rows = await database().query(sql, values);
    return { rows, ms: performance.now() - started };
  }

  it(`loads ${ROWS.toLocaleString("en")} records across ${ORGS} orgs, 5% installation-level`, async () => {
    // Uses one statement and the UUIDv7 time order, so ids still sort with `at`.
    await database().query(`
      insert into core_platform.audit_log
        (id, at, org_id, app_id, kind, actor_type, actor_id, action, resource_type, resource_id, decision, source)
      select
        (lpad(to_hex((extract(epoch from at) * 1000)::bigint), 12, '0') || '7' || substr(md5(n::text), 1, 3) || '8'
          || substr(md5(n::text), 4, 15))::uuid,
        at,
        case when n % 20 = 0 then null else ('00000000-0000-7000-8000-' || lpad((n % ${ORGS})::text, 12, '0'))::uuid end,
        null,
        'authorization',
        'user',
        ('00000000-0000-7000-9000-' || lpad((n % 500)::text, 12, '0'))::uuid,
        (array['insights:datasource:read', 'insights:query:run', 'compliance:finding:read', 'platform:user:manage'])[1 + n % 4],
        'DataSource',
        'ds-' || (n % 1000),
        case when n % 7 = 0 then 'deny' else 'allow' end,
        'console'
      from (
        select n, timestamptz '2026-01-01' + (n || ' seconds')::interval as at from generate_series(1, ${ROWS}) as n
      ) as rows`);
    await database().query("analyze core_platform.audit_log");
    const [count] = await database().query<{ count: number }>(
      // All but the installation's own record of when it began marking records.
      "select count(*)::int as count from core_platform.audit_log where source = 'console'",
    );
    expect(count?.count).toBe(ROWS);
    org = "00000000-0000-7000-8000-000000000003";
    actor = "00000000-0000-7000-9000-000000000003";
  });

  const range = ["2026-01-02", "2026-01-10"];
  const page = "order by at desc, id desc limit 100";

  it.each([
    ["no filter", "", []],
    ["the actor", "and actor_id = $4", ["actor"]],
    // Org 3's records all fall on the fourth action, given how the rows are generated.
    ["the action", "and action = $4", ["platform:user:manage"]],
    ["the resource", "and resource_type = 'DataSource' and resource_id = $4", ["ds-3"]],
    ["the decision", "and decision = $4", ["deny"]],
  ] as const)("returns an org's newest 100 filtered by %s in under 1 second", async (_label, filter, extra) => {
    const values = [org, ...range, ...extra.map((value) => (value === "actor" ? actor : value))];
    const { rows, ms } = await timed(
      `select * from core_platform.audit_log where org_id = $1 and at >= $2 and at < $3 ${filter} ${page}`,
      values,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(ms).toBeLessThan(1000);
  });

  it("returns the newest 100 installation-level records in under 1 second", async () => {
    const { rows, ms } = await timed(
      `select * from core_platform.audit_log where org_id is null and at >= $1 and at < $2 ${page}`,
      range,
    );
    expect(rows).toHaveLength(100);
    expect(ms).toBeLessThan(1000);
  });
});
