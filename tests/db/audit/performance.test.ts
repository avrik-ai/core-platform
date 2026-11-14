/**
 * SC-004 (008 task T033): with 1,000,000 audit records across 3 orgs, 10% of them list pages, the audit log's first
 * page appears in under 1 second with no filter or any one filter, and in under 2 seconds with three combined. Timed
 * through listAuditRecords, authorization check included, and reported as the p95. Run alone with `pnpm test:perf`.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { type AuditFilters, listAuditRecords } from "../../../src/server/audit/records.ts";
import type { Access } from "../../../src/server/authz/access.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditWorlds, createTestAudit, type TestAudit } from "./helpers.ts";

const ROWS = 1_000_000;
const RUNS = 20;
const ACTIONS = [
  "demo:project:read",
  "demo:project:update",
  "platform:user:read",
  "platform:org:updated",
  "platform:auth:sign-in",
  "platform:role:assigned",
  "platform:app:read",
  "platform:audit:read",
];

describe("audit log first page at volume (SC-004)", () => {
  const database = migratedDatabase();
  let setup: TestAudit;
  const worlds = auditWorlds(database, () => setup);
  let access: Access;
  let appId = "";
  let actorId = "";

  beforeAll(async () => {
    setup = createTestAudit(database());
    await setup.authz.syncBuiltIns();
  });

  it(`loads ${ROWS.toLocaleString("en")} records across 3 orgs, 10% list pages`, { timeout: 600_000 }, async () => {
    const orgs = [await worlds.org(), await worlds.org(), await worlds.org()];
    const apps: string[] = [];
    for (const world of orgs) {
      const third = await worlds.make.app(world.org.id, { name: "Support" });
      apps.push(String(world.sales.id), String(world.marketing.id), String(third.id));
    }
    access = orgs[0]?.ownerAccess as Access;
    appId = apps[0] as string;
    actorId = "00000000-0000-7000-9000-000000000003";
    // One statement over 30 days: org n % 3; its 3 Apps or none; 200 people; every 10th record a list page of 10
    // items; every 7th a deny; every 20th a module event (feature 011).
    await database().query(
      `insert into core_platform.audit_log
         (id, at, org_id, app_id, kind, actor_type, actor_id, actor_label, action, resource_type, resource_id, decision,
          source, details, module)
       select
         gen_random_uuid(),
         now() - ((n::float / $1::int) * interval '30 days'),
         ($2::uuid[])[1 + n % 3],
         case when (n / 3) % 4 = 3 then null else ($3::uuid[])[1 + (n % 3) * 3 + (n / 3) % 4] end,
         case when n % 10 = 0 or n % 10 between 1 and 6 then 'authorization'
              when n % 10 in (7, 8) then 'admin_change' when n % 20 = 9 then 'module_event' else 'authentication' end,
         'user',
         ('00000000-0000-7000-9000-' || lpad((n % 200)::text, 12, '0'))::uuid,
         'person' || (n % 200) || '@example.com',
         case when n % 20 = 9 then 'notes:note:export' else ($4::text[])[1 + n % 8] end,
         case when n % 10 = 0 then null else 'demo::Project' end,
         case when n % 10 = 0 then null else 'p-' || (n % 5000) end,
         case when n % 10 between 0 and 6 then (case when n % 7 = 0 then 'deny' else 'allow' end) end,
         case when n % 50 = 0 then 'cli' else 'console' end,
         case when n % 10 = 0 then jsonb_build_object('via', 'session', 'items', (
           select jsonb_agg(jsonb_build_object('action', 'demo:project:read', 'resourceType', 'demo::Project',
             'resourceId', 'p-' || ((n + k * 37) % 5000), 'allowed', (n + k) % 9 <> 0, 'policies', '[]'::jsonb))
           from generate_series(0, 9) as k))
         else '{"via":"session"}'::jsonb end,
         case when n % 20 = 9 then 'notes' end
       from generate_series(1, $1::int) as n`,
      [ROWS, orgs.map((world) => String(world.org.id)), apps, ACTIONS],
    );
    await database().query("analyze core_platform.audit_log");
    const [count] = await database().query<{ count: number }>(
      "select count(*)::int as count from core_platform.audit_log",
    );
    expect(count?.count).toBeGreaterThanOrEqual(ROWS);
  });

  async function p95(filters: AuditFilters) {
    const times: number[] = [];
    let shown = 0;
    for (let index = 0; index < RUNS; index++) {
      const started = performance.now();
      const page = await listAuditRecords(access, filters, { limit: 25 });
      times.push(performance.now() - started);
      shown = page.items.length;
    }
    times.sort((a, b) => a - b);
    return { p95: times[Math.ceil(RUNS * 0.95) - 1] ?? Number.POSITIVE_INFINITY, median: times[RUNS / 2] ?? 0, shown };
  }

  const single: [string, () => AuditFilters][] = [
    ["no filter", () => ({})],
    ["kind", () => ({ kind: "admin_change" })],
    ["actor", () => ({ actor: { type: "user", id: actorId } })],
    ["action", () => ({ action: "platform:role:assigned" })],
    ["resource", () => ({ resourceType: "demo::Project", resourceId: "p-123" })],
    ["decision", () => ({ decision: "deny" })],
    ["App", () => ({ appId })],
    ["source", () => ({ source: "cli" })],
    ["module (feature 011, SC-005)", () => ({ module: "notes" })],
    ["module and action (feature 011, SC-005)", () => ({ module: "notes", action: "notes:note:export" })],
  ];

  it.each(single)("shows the first page filtered by %s in under 1 second (p95)", async (label, filters) => {
    const result = await p95(filters());
    console.log(`SC-004 ${label}: p95 ${result.p95.toFixed(1)} ms, median ${result.median.toFixed(1)} ms`);
    expect(result.shown).toBeGreaterThan(0);
    expect(result.p95).toBeLessThan(1000);
  });

  const combined: [string, () => AuditFilters][] = [
    [
      "actor, action and decision",
      () => ({ actor: { type: "user", id: actorId }, action: "platform:org:updated", decision: "deny" }),
    ],
    [
      "resource, decision and App",
      () => ({ resourceType: "demo::Project", resourceId: "p-123", decision: "allow", appId }),
    ],
    ["kind, App and source", () => ({ kind: "authorization", appId, source: "cli" })],
  ];

  it.each(combined)("shows the first page filtered by %s in under 2 seconds (p95)", async (label, filters) => {
    const result = await p95(filters());
    console.log(`SC-004 ${label}: p95 ${result.p95.toFixed(1)} ms, median ${result.median.toFixed(1)} ms`);
    expect(result.p95).toBeLessThan(2000);
  });
});
