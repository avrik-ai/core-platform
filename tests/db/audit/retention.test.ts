/**
 * Audit retention (008 task T061; FR-022, FR-022a): the org setting through updateOrgSettings, the installation
 * setting through the CLI, a run that removes only older records per org and for the installation in batches and
 * records each removal, the database's 1-year floor, shortening, and the next run.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { applyAuditRetention, getAuditRetention } from "../../../src/server/audit/retention.ts";
import { getOrgSettings, updateOrgSettings } from "../../../src/server/directory/orgs.ts";
import { parseAuditArgs, runAuditCommand } from "../../../src/tools/audit-cli.ts";
import { EXIT_CODES } from "../../../src/tools/db-usage.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditWorlds, code, createTestAudit, DAY, seed, type TestAudit } from "./helpers.ts";

describe("audit retention", () => {
  const database = migratedDatabase();
  let setup: TestAudit;
  const worlds = auditWorlds(database, () => setup);

  beforeAll(async () => {
    setup = createTestAudit(database());
    await setup.authz.syncBuiltIns();
  });

  afterEach(async () => {
    setup.internals.limits.retentionBatch = 10_000;
    setup.internals.limits.forceCutoffDays = null;
    // Keep runs in one test from removing another test's records.
    await database().query("update core_platform.orgs set audit_retention_days = null");
    await database().query("update core_platform.installation_settings set audit_retention_days = null");
  });

  async function cli(...args: string[]) {
    const lines: string[] = [];
    const errors: string[] = [];
    const command = parseAuditArgs(args, { DATABASE_URL: "postgres://unused" });
    if ("error" in command) return { code: EXIT_CODES.usage, out: "", err: command.error };
    const result = await runAuditCommand(command, {
      log: (line) => lines.push(line),
      error: (line) => errors.push(line),
      db: database().db as never,
    });
    return { code: result, out: lines.join("\n"), err: errors.join("\n") };
  }

  const ages = (orgId: unknown) =>
    database().query<{ days: number }>(
      `select floor(extract(epoch from now() - at) / 86400)::int as days from core_platform.audit_log
       where org_id = $1 and action = 'platform:test:changed' order by at`,
      [orgId],
    );
  const applied = (orgId: unknown) =>
    database().query<{ details: Record<string, unknown>; actor_type: string; kind: string }>(
      `select details, actor_type, kind from core_platform.audit_log
       where org_id = $1 and action = 'platform:audit:retention-applied'`,
      [orgId],
    );
  const at = (days: number) => new Date(Date.now() - days * DAY);

  it("accepts only the offered periods through the org settings, audited with old and new values", async () => {
    const { org, ownerAccess, member, as } = await worlds.org();
    const settings = await getOrgSettings(ownerAccess);
    expect(settings.auditRetentionDays).toBeNull();
    expect(await code(updateOrgSettings(ownerAccess, { auditRetentionDays: 30, base: settings.base } as never))).toBe(
      "invalid",
    );
    const saved = await updateOrgSettings(ownerAccess, { auditRetentionDays: 730, base: settings.base });
    expect(saved.auditRetentionDays).toBe(730);
    const [change] = await database().query<{ details: { before: unknown; after: unknown } }>(
      "select details from core_platform.audit_log where org_id = $1 and action = 'platform:org:updated'",
      [org.id],
    );
    expect(change?.details.before).toMatchObject({ auditRetentionDays: null });
    expect(change?.details.after).toEqual({ auditRetentionDays: 730 });
    const forever = await updateOrgSettings(ownerAccess, { auditRetentionDays: null, base: saved.base });
    expect(forever.auditRetentionDays).toBeNull();
    // platform:settings:manage is required: an Auditor can read the setting, not change it.
    const auditor = await member([{ role: "platform:auditor" }]);
    expect(await code(updateOrgSettings(as(auditor), { auditRetentionDays: 365, base: forever.base }))).toBe(
      "not-found",
    );
    expect((await getAuditRetention(as(auditor))).days).toBeNull();
    const plain = await member();
    expect(await code(getAuditRetention(as(plain)))).toBe("not-found");
  });

  it("sets the installation's period through the CLI, audited", async () => {
    expect((await cli("audit", "retention", "set", "--installation", "--days", "30")).code).toBe(EXIT_CODES.usage);
    const set = await cli("audit", "retention", "set", "--installation", "--days", "1095");
    expect(set.code).toBe(EXIT_CODES.ok);
    const [row] = await database().query("select audit_retention_days from core_platform.installation_settings");
    expect(row?.audit_retention_days).toBe(1095);
    const [change] = await database().query<{ details: unknown; actor_label: string; source: string }>(
      `select details, actor_label, source from core_platform.audit_log
       where org_id is null and action = 'platform:audit:retention-changed' order by at desc limit 1`,
    );
    expect(change).toMatchObject({
      details: { before: { auditRetentionDays: null }, after: { auditRetentionDays: 1095 } },
      actor_label: "core-platform CLI",
      source: "cli",
    });
  });

  it("removes only older records, per org and for the installation, in batches, recording each org once", async () => {
    const first = await worlds.org();
    const second = await worlds.org();
    const untouched = await worlds.org();
    await database().query("update core_platform.orgs set audit_retention_days = 365 where id = $1", [first.org.id]);
    await database().query("update core_platform.orgs set audit_retention_days = 730 where id = $1", [second.org.id]);
    await database().query("update core_platform.installation_settings set audit_retention_days = 365");
    await seed(database, [
      ...[400, 500, 600, 700, 800].map((days) => ({ org: first.org.id, at: at(days) })),
      { org: first.org.id, at: at(100) },
      ...[400, 800].map((days) => ({ org: second.org.id, at: at(days) })),
      ...[400, 2000].map((days) => ({ org: untouched.org.id, at: at(days) })),
      { at: at(500), action: "platform:test:changed" },
      { at: at(10), action: "platform:test:changed" },
    ]);
    setup.internals.limits.retentionBatch = 2;
    const result = await applyAuditRetention(setup.audit);
    expect(result).toEqual({ orgs: 2, removed: 7 });
    expect((await ages(first.org.id)).map((row) => row.days)).toEqual([100]);
    expect((await ages(second.org.id)).map((row) => row.days)).toEqual([400]);
    expect((await ages(untouched.org.id)).map((row) => row.days)).toEqual([2000, 400]);
    const [firstRecord, ...more] = await applied(first.org.id);
    expect(more).toEqual([]);
    expect(firstRecord).toMatchObject({ actor_type: "system", kind: "admin_change", details: { count: 5, days: 365 } });
    expect(new Date(String(firstRecord?.details.from)).getTime()).toBeLessThan(
      new Date(String(firstRecord?.details.to)).getTime(),
    );
    expect(Math.round((Date.now() - Date.parse(String(firstRecord?.details.from))) / DAY)).toBe(800);
    expect(Math.round((Date.now() - Date.parse(String(firstRecord?.details.to))) / DAY)).toBe(400);
    expect((await applied(second.org.id))[0]?.details).toMatchObject({ count: 1 });
    expect(await applied(untouched.org.id)).toEqual([]);
    const installation = await database().query<{ days: number }>(
      `select floor(extract(epoch from now() - at) / 86400)::int as days from core_platform.audit_log
       where org_id is null and action = 'platform:test:changed'`,
    );
    expect(installation.map((row) => row.days)).toEqual([10]);
    const [run] = await database().query<{ details: Record<string, unknown> }>(
      `select details from core_platform.audit_log where org_id is null and action = 'platform:audit:retention-applied'
       order by at desc limit 1`,
    );
    expect(run?.details).toMatchObject({ count: 1, orgs: 2, removed: 7 });
  });

  it("removes old module events with the org's other records, and counts them (feature 011, US4)", async () => {
    const { org } = await worlds.org();
    await database().query("update core_platform.orgs set audit_retention_days = 730 where id = $1", [org.id]);
    await seed(database, [
      { org: org.id, at: at(900), kind: "module_event", action: "notes:note:export" },
      { org: org.id, at: at(800) },
      { org: org.id, at: at(400), kind: "module_event", action: "notes:note:export" },
    ]);
    const result = await applyAuditRetention(setup.audit);
    expect(result.removed).toBeGreaterThanOrEqual(2);
    const left = await database().query<{ kind: string; days: number }>(
      `select kind, floor(extract(epoch from now() - at) / 86400)::int as days from core_platform.audit_log
       where org_id = $1 and action <> 'platform:audit:retention-applied' and at < now() - interval '1 day'`,
      [org.id],
    );
    expect(left).toEqual([{ kind: "module_event", days: 400 }]);
    expect((await applied(org.id))[0]?.details).toMatchObject({ count: 2 });
  });

  it("can't remove records younger than their period, even with a forced 1-day cutoff", async () => {
    const { org } = await worlds.org();
    await database().query("update core_platform.orgs set audit_retention_days = 365 where id = $1", [org.id]);
    await seed(database, [
      { org: org.id, at: at(30) },
      { org: org.id, at: at(200) },
      { org: org.id, at: at(400) },
    ]);
    // The database's function keeps to the stored period whatever cutoff it's given.
    setup.internals.limits.forceCutoffDays = 1;
    await applyAuditRetention(setup.audit);
    expect((await ages(org.id)).map((row) => row.days)).toEqual([200, 30]);
    // And the append-only trigger refuses anything younger than a year, for any role, with the retention setting on.
    const client = await database().pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('core_platform.audit_retention', 'on', true)");
      await expect(
        client.query("delete from core_platform.audit_log where org_id = $1 and action <> $2", [
          org.id,
          "platform:audit:retention-applied",
        ]),
      ).rejects.toThrow(/append-only/);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  it("lets a role that doesn't own the tables remove only what the retention function removes", async () => {
    const { org } = await worlds.org();
    await database().query("update core_platform.orgs set audit_retention_days = 730 where id = $1", [org.id]);
    await seed(database, [
      { org: org.id, at: at(500) },
      { org: org.id, at: at(900) },
    ]);
    const role = `audit_runtime_${Date.now()}`;
    const client = await database().pool.connect();
    try {
      await client.query(`create role ${role}`);
      await client.query(`grant usage on schema core_platform to ${role}`);
      await client.query(`grant select, insert, update, delete on all tables in schema core_platform to ${role}`);
      await client.query("begin");
      await client.query(`set local role ${role}`);
      // Setting the retention switch itself no longer opens the trigger for a role that doesn't own the log.
      await client.query("select set_config('core_platform.audit_retention', 'on', true)");
      await client.query("savepoint direct");
      await expect(
        client.query("delete from core_platform.audit_log where org_id = $1 and at < now() - interval '800 days'", [
          org.id,
        ]),
      ).rejects.toThrow(/append-only/);
      await client.query("rollback to savepoint direct");
      // Nor may it run the function until it's granted.
      await client.query("savepoint ungranted");
      await expect(client.query("select core_platform.remove_expired_audit($1, now(), 100)", [org.id])).rejects.toThrow(
        /permission denied/,
      );
      await client.query("rollback to savepoint ungranted");
      await client.query("reset role");
      await client.query(
        `grant execute on function core_platform.remove_expired_audit(uuid, timestamptz, integer) to ${role}`,
      );
      await client.query(`set local role ${role}`);
      // Granted, it removes what's past the org's two years, and not the record that's only past one.
      const removed = await client.query("select core_platform.remove_expired_audit($1, now(), 100)", [org.id]);
      expect(removed.rowCount).toBe(1);
      await client.query("commit");
    } finally {
      await client.query("rollback").catch(() => undefined);
      await client.query("reset role");
      await client.query(`drop owned by ${role}`);
      await client.query(`drop role ${role}`);
      client.release();
    }
    expect((await ages(org.id)).map((row) => row.days)).toEqual([500]);
  });

  it("applies a shorter period at the next run, and gives the next run's date", async () => {
    const { org, ownerAccess } = await worlds.org();
    await seed(database, [
      { org: org.id, at: at(800) },
      { org: org.id, at: at(1200) },
    ]);
    const settings = await getOrgSettings(ownerAccess);
    const longer = await updateOrgSettings(ownerAccess, { auditRetentionDays: 1095, base: settings.base });
    await applyAuditRetention(setup.audit);
    expect((await ages(org.id)).map((row) => row.days)).toEqual([800]);
    await updateOrgSettings(ownerAccess, { auditRetentionDays: 730, base: longer.base });
    // Nothing changes until the next run.
    expect((await ages(org.id)).map((row) => row.days)).toEqual([800]);
    await applyAuditRetention(setup.audit);
    expect(await ages(org.id)).toEqual([]);
    const retention = await getAuditRetention(ownerAccess);
    expect(retention.days).toBe(730);
    const [last] = await database().query<{ at: Date }>(
      `select at from core_platform.audit_log where org_id is null and action = 'platform:audit:retention-applied'
       order by at desc limit 1`,
    );
    expect(retention.nextRunAfter).toBe(new Date((last ? last.at.getTime() : 0) + DAY).toISOString());
  });

  it("runs from the CLI", async () => {
    const { org } = await worlds.org();
    expect((await cli("audit", "retention", "set", "--org", String(org.slug), "--days", "365")).code).toBe(
      EXIT_CODES.ok,
    );
    const [change] = await database().query<{ details: unknown }>(
      "select details from core_platform.audit_log where org_id = $1 and action = 'platform:audit:retention-changed'",
      [org.id],
    );
    expect(change?.details).toEqual({ before: { auditRetentionDays: null }, after: { auditRetentionDays: 365 } });
    await seed(database, [{ org: org.id, at: at(500) }]);
    const run = await cli("audit", "retention", "run");
    expect(run.code).toBe(EXIT_CODES.ok);
    expect(run.out).toContain("Removed 1 audit record(s) from 1 org(s)");
    expect(await ages(org.id)).toEqual([]);
  });
});
