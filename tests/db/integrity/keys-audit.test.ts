/**
 * Feature 008's storage rules (task T006, data-model.md): App service accounts, key expiry and names, rotation's
 * deferred link, retention settings and the audit log's retention-only delete path.
 */

import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { factories, outcome, PG } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";

const DAY = 86_400_000;

describe("service account and key storage rules", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const query = (text: string, values: unknown[] = []) => database().query(text, values);

  it("fixes an App service account's App and keeps its keys and roles there", async () => {
    const org = await make.org();
    const app = await make.app(org.id);
    const other = await make.app(org.id);
    const account = await make.serviceAccount(org.id, { app_id: app.id });

    expect(
      await outcome(
        query("update core_platform.service_accounts set app_id = $2 where id = $1", [account.id, other.id]),
      ),
    ).toBe(PG.checkViolation);
    expect(
      await outcome(query("update core_platform.service_accounts set app_id = null where id = $1", [account.id])),
    ).toBe(PG.checkViolation);
    expect(await outcome(make.apiKey(org.id, account.id, { app_id: app.id }))).toBe("ok");
    expect(await outcome(make.apiKey(org.id, account.id, { app_id: other.id }))).toBe(PG.checkViolation);
    expect(await outcome(make.apiKey(org.id, account.id))).toBe(PG.checkViolation);

    const role = await make.role(org.id, { scope: "app" });
    expect(
      await outcome(
        make.roleAssignment({
          org_id: org.id,
          role_id: role.id,
          principal_type: "service_account",
          service_account_id: account.id,
          app_id: app.id,
        }),
      ),
    ).toBe("ok");
    expect(
      await outcome(
        make.roleAssignment({
          org_id: org.id,
          role_id: role.id,
          principal_type: "service_account",
          service_account_id: account.id,
          app_id: other.id,
        }),
      ),
    ).toBe(PG.checkViolation);
    expect(
      await outcome(
        make.roleAssignment({
          org_id: org.id,
          role_id: role.id,
          principal_type: "service_account",
          service_account_id: account.id,
        }),
      ),
    ).toBe(PG.checkViolation);

    // An org service account can have keys and roles anywhere in its org.
    const orgAccount = await make.serviceAccount(org.id);
    expect(await outcome(make.apiKey(org.id, orgAccount.id))).toBe("ok");
    expect(await outcome(make.apiKey(org.id, orgAccount.id, { app_id: other.id }))).toBe("ok");
  });

  it("refuses an App from another org", async () => {
    const org = await make.org();
    const elsewhere = await make.app((await make.org()).id);
    expect(await outcome(make.serviceAccount(org.id, { app_id: elsewhere.id }))).toBe(PG.foreignKeyViolation);
  });

  it("requires keys written by feature 008 to expire within a year", async () => {
    const org = await make.org();
    const account = await make.serviceAccount(org.id);
    const by = { created_by_type: "user", created_by_id: newId(), created_by_label: "admin@example.com" };
    expect(await outcome(make.apiKey(org.id, account.id, { ...by, expires_at: null }))).toBe(PG.checkViolation);
    expect(
      await outcome(make.apiKey(org.id, account.id, { ...by, expires_at: new Date(Date.now() + 400 * DAY) })),
    ).toBe(PG.checkViolation);
    expect(
      await outcome(make.apiKey(org.id, account.id, { ...by, expires_at: new Date(Date.now() + 365 * DAY) })),
    ).toBe("ok");
    // An older application version writes no creator, and stays accepted (constitution Principle V).
    expect(await outcome(make.apiKey(org.id, account.id, { expires_at: null }))).toBe("ok");
  });

  it("keeps key names unique among a service account's current keys", async () => {
    const org = await make.org();
    const account = await make.serviceAccount(org.id);
    const first = await make.apiKey(org.id, account.id, { name: "Ingest" });
    expect(await outcome(make.apiKey(org.id, account.id, { name: "ingest" }))).toBe(PG.uniqueViolation);
    // Rotation: the old key names its replacement first, and the deferred link is checked at commit.
    const client = await database().pool.connect();
    try {
      await client.query("begin");
      // These check the database's own rules, so they write as SQL would, without sealing.
      await client.query("select set_config('core_platform.trust_bypass', 'on', true)");
      const next = newId();
      await client.query("update core_platform.api_keys set replaced_by_id = $2 where id = $1", [first.id, next]);
      await client.query(
        `insert into core_platform.api_keys (id, org_id, service_account_id, name, key_prefix, key_hash, expires_at)
         values ($1, $2, $3, 'Ingest', $4, $5, now() + interval '30 days')`,
        [next, org.id, account.id, `acp_${newId().slice(-10)}`, `hash:${newId()}${newId()}`],
      );
      await client.query("commit");
    } finally {
      client.release();
    }
    // A link to a key that never appears fails at commit.
    const dangling = await database().pool.connect();
    try {
      await dangling.query("begin");
      await dangling.query("select set_config('core_platform.trust_bypass', 'on', true)");
      const other = await make.apiKey(org.id, account.id, { name: "Other" });
      await dangling.query("update core_platform.api_keys set replaced_by_id = $2 where id = $1", [other.id, newId()]);
      expect(await outcome(dangling.query("commit"))).toBe(PG.foreignKeyViolation);
    } finally {
      await dangling.query("rollback").catch(() => undefined);
      dangling.release();
    }
    expect(
      await outcome(query("update core_platform.api_keys set replaced_by_id = id where id = $1", [first.id])),
    ).toBe(PG.checkViolation);
  });

  it("allows only the offered retention periods, and one installation row", async () => {
    const org = await make.org();
    expect(
      await outcome(query("update core_platform.orgs set audit_retention_days = 100 where id = $1", [org.id])),
    ).toBe(PG.checkViolation);
    expect(
      await outcome(query("update core_platform.orgs set audit_retention_days = 730 where id = $1", [org.id])),
    ).toBe("ok");
    const rows = await query("select id, audit_retention_days from core_platform.installation_settings");
    expect(rows).toEqual([{ id: true, audit_retention_days: null }]);
    expect(await outcome(query("insert into core_platform.installation_settings (id) values (false)"))).toBe(
      PG.checkViolation,
    );
  });
});

describe("audit records under retention", () => {
  const database = migratedDatabase();
  const make = factories(database);

  async function withRetention<T>(run: (q: (text: string, values?: unknown[]) => Promise<unknown>) => Promise<T>) {
    const client = await database().pool.connect();
    try {
      await client.query("begin");
      await client.query("set local core_platform.audit_retention = 'on'");
      const result = await run((text, values) => client.query(text, values));
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }

  it("refuses updates and truncation, and deletes without the retention setting", async () => {
    const record = await make.audit();
    const query = (text: string, values: unknown[] = []) => database().query(text, values);
    expect(await outcome(query("update core_platform.audit_log set action = 'x' where id = $1", [record.id]))).toBe(
      PG.restrictViolation,
    );
    expect(await outcome(query("delete from core_platform.audit_log where id = $1", [record.id]))).toBe(
      PG.restrictViolation,
    );
    expect(await outcome(query("truncate core_platform.audit_log"))).toBe(PG.restrictViolation);
    expect(
      await outcome(
        withRetention((q) => q("update core_platform.audit_log set action = 'x' where id = $1", [record.id])),
      ),
    ).toBe(PG.restrictViolation);
  });

  it("deletes only records older than a year, even on the retention path", async () => {
    const recent = await make.audit({ at: new Date(Date.now() - 300 * DAY) });
    const old = await make.audit({ at: new Date(Date.now() - 400 * DAY) });
    expect(
      await outcome(withRetention((q) => q("delete from core_platform.audit_log where id = $1", [recent.id]))),
    ).toBe(PG.restrictViolation);
    expect(await outcome(withRetention((q) => q("delete from core_platform.audit_log where id = $1", [old.id])))).toBe(
      "ok",
    );
    const left = await database().query("select id from core_platform.audit_log where id = any($1)", [
      [recent.id, old.id],
    ]);
    expect(left.map((row) => row.id)).toEqual([recent.id]);
  });
});
