/**
 * Performance (004 task T063, SC-003): in an org with 500 roles, 2,000 rules and 10,000 assignments, a single check
 * adds under 10 ms and a 100-item batch under 50 ms at the 95th percentile, audit insert included, on a warm cache.
 * Routine sign-ins and org switches during the run don't make the snapshot reload. Run alone with `pnpm test:perf`;
 * `pnpm test:db` leaves it out (vitest.db.config.ts).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { compileRule } from "../../../src/server/authz/compiler.ts";
import { readVersions } from "../../../src/server/authz/snapshot.ts";
import { migratedDatabase } from "../helpers.ts";
import { asUser, createTestAuthz, demoRule, internals, project, type TestAuthz, worlds } from "./helpers.ts";

const p95 = (samples: number[]) => [...samples].sort((a, b) => a - b)[Math.floor(samples.length * 0.95)] as number;

describe("performance", () => {
  const database = migratedDatabase();
  const { world } = worlds(database);
  let setup: TestAuthz;
  let subject: { orgId: string; user: Record<string, unknown>; appId: string };

  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
    const { org, user, appA } = await world();
    const orgId = String(org.id);
    const { definition } = internals(setup.authz);
    // 500 roles, each including one set of 4 rules: 2,000 rules.
    const roleIds: string[] = [];
    const sets: unknown[][] = [];
    const versions: unknown[][] = [];
    const policies: unknown[][] = [];
    const links: unknown[][] = [];
    const roles: unknown[][] = [];
    for (let i = 0; i < 500; i++) {
      const roleId = newId();
      const setId = newId();
      const versionId = newId();
      roleIds.push(roleId);
      const rules = [
        demoRule({ actions: ["demo:project:read"] }),
        demoRule({
          actions: ["demo:project:update"],
          conditions: [{ kind: "attribute", name: "environment", values: ["sandbox"] }],
        }),
        demoRule({ resourceType: "Document", actions: ["demo:document:read"] }),
        demoRule({
          effect: "deny",
          actions: ["demo:project:delete"],
          conditions: [{ kind: "tag", key: "locked", values: ["yes"] }],
        }),
      ];
      roles.push([roleId, orgId, `Role ${i}`]);
      sets.push([setId, orgId, `Set ${i}`]);
      versions.push([versionId, setId, orgId, JSON.stringify(rules)]);
      for (const [index, rule] of rules.entries()) {
        policies.push([newId(), orgId, compileRule(definition, rule, { kind: "role", setId }), versionId, index]);
      }
      links.push([roleId, setId, orgId]);
    }
    const insert = async (sql: string, rows: unknown[][], width: number) => {
      for (let start = 0; start < rows.length; start += 500) {
        const chunk = rows.slice(start, start + 500);
        const values = chunk
          .map((_, r) => `(${Array.from({ length: width }, (_, c) => `$${r * width + c + 1}`).join(", ")})`)
          .join(", ");
        await database().query(`${sql} values ${values}`, chunk.flat());
      }
    };
    await insert(
      "insert into core_platform.roles (id, org_id, name, scope) ",
      roles.map(([id, org, name]) => [id, org, name, "app"]),
      4,
    );
    await insert(
      "insert into core_platform.permission_sets (id, org_id, kind, name) ",
      sets.map(([id, org, name]) => [id, org, "role", name]),
      4,
    );
    await insert(
      "insert into core_platform.permission_set_versions (id, permission_set_id, org_id, version, rules, summary, author_type) ",
      versions.map(([id, set, org, rules]) => [id, set, org, 1, rules, "Perf.", "system"]),
      7,
    );
    await insert(
      "insert into core_platform.policies (id, org_id, kind, cedar_text, permission_set_version_id, rule_index) ",
      policies.map(([id, org, text, version, index]) => [id, org, "static", text, version, index]),
      6,
    );
    await insert("insert into core_platform.role_permission_sets (role_id, permission_set_id, org_id) ", links, 3);
    // 2,000 members with 5 roles each: 10,000 assignments.
    await database().query(
      `insert into core_platform.users (id, email, name)
         select gen_random_uuid(), 'perf-' || g || '-' || $1 || '@example.com', 'Perf ' || g from generate_series(1, 2000) g`,
      [orgId.slice(-12)],
    );
    await database().query(
      `insert into core_platform.org_members (id, org_id, user_id)
         select gen_random_uuid(), $1, id from core_platform.users where email like 'perf-%-' || $2 || '@example.com'`,
      [orgId, orgId.slice(-12)],
    );
    const members = (
      await database().query<{ id: string }>(
        // Not the person being checked, who gets their own 5 roles below; a role twice would break the unique index.
        "select user_id as id from core_platform.org_members where org_id = $1 and user_id <> $2 order by user_id",
        [orgId, user.id],
      )
    ).map((row) => row.id);
    const assignments: unknown[][] = [];
    members.slice(0, 2000).forEach((userId, i) => {
      for (let k = 0; k < 5; k++) assignments.push([newId(), orgId, roleIds[(i * 5 + k) % 500], "user", userId]);
    });
    await insert(
      "insert into core_platform.role_assignments (id, org_id, role_id, principal_type, user_id) ",
      assignments,
      5,
    );
    // The person being checked holds 5 of the roles too.
    for (let k = 0; k < 5; k++) {
      await database().query(
        "insert into core_platform.role_assignments (id, org_id, role_id, principal_type, user_id) values ($1, $2, $3, 'user', $4)",
        [newId(), orgId, roleIds[k * 97], user.id],
      );
    }
    subject = { orgId, user, appId: String(appA.id) };
  }, 300_000);

  it("checks under 10 ms and batches of 100 under 50 ms at p95, without reloading on sign-ins", async () => {
    const [{ n: roleCount }] = (await database().query<{ n: number }>(
      "select count(*)::int as n from core_platform.roles where org_id = $1",
      [subject.orgId],
    )) as [{ n: number }];
    const [{ n: assignmentCount }] = (await database().query<{ n: number }>(
      "select count(*)::int as n from core_platform.role_assignments where org_id = $1",
      [subject.orgId],
    )) as [{ n: number }];
    expect(roleCount).toBe(500);
    expect(assignmentCount).toBeGreaterThanOrEqual(10_000);

    const access = asUser(setup.authz, subject.user, subject.orgId);
    const resource = project("p1", subject.appId, { environment: "sandbox" });
    expect(await access.check("demo:project:update", resource)).toBe(true); // warms the cache
    const loadsBefore = internals(setup.authz).cache.loads;

    const single: number[] = [];
    const versionReads: number[] = [];
    for (let i = 0; i < 200; i++) {
      if (i % 20 === 0) {
        // Routine activity: feature 003 updates these on every sign-in and org switch.
        await database().query(
          "update core_platform.org_members set last_used_at = now() where org_id = $1 and user_id = $2",
          [subject.orgId, subject.user.id],
        );
      }
      const start = performance.now();
      await access.check("demo:project:update", resource);
      single.push(performance.now() - start);
      const read = performance.now();
      await readVersions(internals(setup.authz).db, subject.orgId);
      versionReads.push(performance.now() - read);
    }
    const items = Array.from({ length: 100 }, (_, i) =>
      project(`p${i}`, subject.appId, { environment: i % 2 ? "sandbox" : "production" }),
    );
    const batches: number[] = [];
    for (let i = 0; i < 40; i++) {
      const start = performance.now();
      await access.filter("demo:project:update", items, (item) => item);
      batches.push(performance.now() - start);
    }
    console.log(
      `SC-003: single check p95 ${p95(single).toFixed(2)} ms (version read p95 ${p95(versionReads).toFixed(2)} ms), 100-item batch p95 ${p95(batches).toFixed(2)} ms`,
    );
    expect(p95(single)).toBeLessThan(10);
    expect(p95(batches)).toBeLessThan(50);
    expect(internals(setup.authz).cache.loads).toBe(loadsBefore);
  }, 300_000);
});
