/**
 * US4, SC-009: no column can hold a plain API key or cloud credential (FR-012, FR-013). Feature 008 repeats the scan
 * once it creates real keys.
 */
import { describe, expect, it } from "vitest";

import { factories, outcome, PG } from "./factories.ts";
import { migratedDatabase } from "./helpers.ts";
import { randomBytes } from "node:crypto";

describe("secrets in storage", () => {
  const database = migratedDatabase();
  const make = factories(database);

  it("only key_prefix, key_hash and credential_ref can hold key or credential material", async () => {
    const columns = await database().query<{ name: string }>(`
      select table_name || '.' || column_name as name from information_schema.columns
       where table_schema = 'core_platform' and table_name not like '\\_\\_%'
         and (column_name ~ '(key|secret|credential|password|token)' or column_name like '%hash%')
       order by 1`);
    expect(columns.map((column) => column.name)).toEqual([
      "api_keys.key_hash",
      "api_keys.key_prefix",
      "cloud_accounts.credential_ref",
    ]);
  });

  it("rejects a key hash that contains the key's prefix, the sign of a plain key stored by mistake", async () => {
    const org = await make.org();
    const serviceAccount = await make.serviceAccount(org.id);
    const prefix = "acp_live1234";
    const plainKey = `${prefix}${randomBytes(24).toString("hex")}`;
    expect(await outcome(make.apiKey(org.id, serviceAccount.id, { key_prefix: prefix, key_hash: plainKey }))).toBe(
      PG.checkViolation,
    );
  });

  it("holds none of the generated secrets after keys and cloud accounts are written", async () => {
    const org = await make.org();
    const serviceAccount = await make.serviceAccount(org.id);
    const secrets: string[] = [];
    for (let index = 0; index < 5; index++) {
      const secret = randomBytes(24).toString("hex");
      secrets.push(secret);
      const hash = (await import("node:crypto")).createHash("sha256").update(secret).digest("hex");
      await make.apiKey(org.id, serviceAccount.id, {
        key_prefix: `acp_${secret.slice(0, 8)}`,
        key_hash: `sha256:${hash}`,
      });
      const cloudSecret = randomBytes(24).toString("hex");
      secrets.push(cloudSecret);
      await make.cloudAccount(org.id, { credential_ref: `secretsmanager://avrik/cloud/${index}` });
    }

    const columns = await database().query<{ table_name: string; column_name: string }>(`
      select table_name, column_name from information_schema.columns
       where table_schema = 'core_platform' and data_type in ('text', 'jsonb', 'uuid')`);
    for (const { table_name, column_name } of columns) {
      for (const secret of secrets) {
        const found = await database().query(
          `select 1 from core_platform.${table_name} where ${column_name}::text like '%' || $1 || '%' limit 1`,
          // The prefix holds the first 8 characters by design, so scan for the secret part after it.
          [secret.slice(8)],
        );
        expect(found, `${table_name}.${column_name}`).toEqual([]);
      }
    }
  });
});
