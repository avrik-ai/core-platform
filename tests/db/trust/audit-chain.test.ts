/**
 * The audit log's chain: an intact log verifies; an edited, removed, forged or truncated one says where; records
 * retention removed don't count against it.
 */
import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { forgetSealerProgress, sealAuditLog, verifyAuditLog } from "../../../src/server/audit/segments.ts";
import { factories } from "../factories.ts";
import { migratedDatabase, testTrust } from "../helpers.ts";

describe("the audit log's chain", () => {
  const database = migratedDatabase();
  const make = factories(database);

  async function records(orgId: unknown, count: number, secondsAgo = 300) {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = newId();
      ids.push(id);
      await database().query(
        `insert into core_platform.audit_log (id, at, kind, org_id, actor_type, action, source, details)
         values ($1, now() - make_interval(secs => $3) + make_interval(secs => $4), 'admin_change', $2, 'system',
                 'platform:test:event', 'test', '{"n": 1}')`,
        [id, orgId, secondsAgo, i],
      );
    }
    return ids;
  }

  const problemsFor = async (orgId: unknown) => {
    const { problems } = await verifyAuditLog(database().db as never, await testTrust.keys());
    return problems.filter((problem) => problem.scope === `org:${orgId}`);
  };

  it("verifies an intact log, and names an edited, removed or forged record", async () => {
    const keys = await testTrust.keys();
    const org = await make.org();
    const ids = await records(org.id, 6);
    expect(await sealAuditLog(database().db as never, keys)).toBeGreaterThanOrEqual(6);
    expect(await problemsFor(org.id)).toEqual([]);

    await database().tamper(
      "update core_platform.audit_log set action = 'platform:test:other' where id = $1",
      [ids[1]],
      {
        triggersOff: true,
      },
    );
    await database().tamper("delete from core_platform.audit_log where id = $1", [ids[3]], { triggersOff: true });
    await database().tamper(
      `insert into core_platform.audit_log (id, at, kind, org_id, actor_type, action, source, details)
       values ($1, now() - interval '5 minutes', 'admin_change', $2, 'system', 'platform:test:forged', 'test', '{}')`,
      [newId(), org.id],
      { triggersOff: true },
    );
    const problems = await problemsFor(org.id);
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ recordId: ids[1], problem: "the record was changed" }),
        expect.objectContaining({ recordId: ids[3], problem: "the record was removed" }),
        expect.objectContaining({ problem: expect.stringMatching(/isn't in the chain/) }),
      ]),
    );
  });

  it("notices the newest segments removed, and a segment changed", async () => {
    const keys = await testTrust.keys();
    const org = await make.org();
    await records(org.id, 3, 600);
    forgetSealerProgress(database().db);
    await sealAuditLog(database().db as never, keys);
    // Written since, and a minute and a half old now: what the next run covers.
    await records(org.id, 3, 90);
    await sealAuditLog(database().db as never, keys);
    expect(await problemsFor(org.id)).toEqual([]);
    // Whoever removes the last segment removes its records too.
    await database().tamper(
      `delete from core_platform.audit_log where id in (
         select (r->>0)::uuid from core_platform.audit_segments s, jsonb_array_elements(s.records) r
          where s.scope = $1 and s.number = 2)`,
      [`org:${org.id}`],
      { triggersOff: true },
    );
    await database().tamper(
      "delete from core_platform.audit_segments where scope = $1 and number = 2",
      [`org:${org.id}`],
      {
        triggersOff: true,
      },
    );
    expect((await problemsFor(org.id)).map((problem) => problem.problem)).toEqual([
      expect.stringMatching(/segments after 1 are gone/),
    ]);
  });

  it("doesn't count records retention removed, and a forged retention record excuses nothing", async () => {
    const keys = await testTrust.keys();
    const org = await make.org();
    const DAY = 86_400;
    const ids = await records(org.id, 4, 400 * DAY);
    const recent = await records(org.id, 2, 1200);
    forgetSealerProgress(database().db);
    await sealAuditLog(database().db as never, keys);
    // Retention removes the two oldest, then records how far it reached; the record is chained like any other.
    await database().tamper("delete from core_platform.audit_log where id = any($1::uuid[])", [ids.slice(0, 2)], {
      triggersOff: true,
    });
    await database().query(
      `insert into core_platform.audit_log (id, at, kind, org_id, actor_type, action, source, details)
       select $1, now() - interval '20 minutes', 'admin_change', $2, 'system', 'platform:audit:retention-applied', 'test',
              jsonb_build_object('to', (select max(at) from core_platform.audit_log where id = any($3::uuid[])) + interval '1 second')`,
      [newId(), org.id, ids.slice(2, 3)],
    );
    forgetSealerProgress(database().db);
    await sealAuditLog(database().db as never, keys);
    expect((await problemsFor(org.id)).filter((problem) => problem.problem === "the record was removed")).toEqual([]);

    // Someone deletes recent records and adds a retention record of their own, reaching now: it isn't chained.
    await database().tamper("delete from core_platform.audit_log where id = any($1::uuid[])", [recent], {
      triggersOff: true,
    });
    await database().tamper(
      `insert into core_platform.audit_log (id, at, kind, org_id, actor_type, action, source, details)
       values ($1, now(), 'admin_change', $2, 'system', 'platform:audit:retention-applied', 'test',
               jsonb_build_object('to', now()))`,
      [newId(), org.id],
      { triggersOff: true },
    );
    const removed = (await problemsFor(org.id)).filter((problem) => problem.problem === "the record was removed");
    expect(removed.map((problem) => problem.recordId).sort()).toEqual([...recent].sort());
  });

  it("notices every segment of a scope removed, and doesn't start its chain again", async () => {
    const keys = await testTrust.keys();
    const org = await make.org();
    await records(org.id, 3, 600);
    forgetSealerProgress(database().db);
    await sealAuditLog(database().db as never, keys);
    await database().tamper("delete from core_platform.audit_segments where scope = $1", [`org:${org.id}`], {
      triggersOff: true,
    });
    forgetSealerProgress(database().db);
    await sealAuditLog(database().db as never, keys);
    const [count] = await database().query<{ n: number }>(
      "select count(*)::int as n from core_platform.audit_segments where scope = $1",
      [`org:${org.id}`],
    );
    expect(count?.n).toBe(0);
    expect((await problemsFor(org.id)).map((problem) => problem.problem)).toEqual(
      expect.arrayContaining([expect.stringMatching(/segments after 0 are gone/)]),
    );
  });

  it("puts a record that arrived late in the next segment", async () => {
    const keys = await testTrust.keys();
    const org = await make.org();
    await records(org.id, 2, 300);
    forgetSealerProgress(database().db);
    await sealAuditLog(database().db as never, keys);
    // A backend's record from an hour ago, delivered after its time's segment closed.
    const [late] = await records(org.id, 1, 3600);
    expect((await problemsFor(org.id)).map((problem) => problem.problem)).toEqual([
      expect.stringMatching(/isn't in the chain/),
    ]);
    forgetSealerProgress(database().db);
    await sealAuditLog(database().db as never, keys);
    expect(await problemsFor(org.id)).toEqual([]);
    const segments = await database().query<{ records: [string][] }>(
      "select records from core_platform.audit_segments where scope = $1 order by number",
      [`org:${org.id}`],
    );
    expect(segments.at(-1)?.records.map(([id]) => id)).toContain(late);
  });
});
