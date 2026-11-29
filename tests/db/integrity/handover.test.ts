/**
 * Handing over the enterprise tables (feature 012, task T058, research R11, SC-005): on a database with pre-split
 * SSO, domain and SCIM data, migration 0021 backfills sign-in requirements and managed marks, then moves all eleven
 * tables into core_platform_handover with every row and id, keeping their foreign keys into core_platform. Password
 * sign-in stays refused for the required domains. On an empty database, the tables are dropped and no handover schema
 * is left.
 */
import { describe, expect, it } from "vitest";

import { HANDOVER_TABLES } from "../../../scripts/check-migrations.ts";
import { migrateCorePlatform } from "../../../src/db/migrate.ts";
import { handoverNotice } from "../../../src/tools/db-cli.ts";
import { browser, createTestAuth } from "../auth/helpers.ts";
import { loadRepresentativeData } from "../fixtures/representative-data.ts";
import { createDatabase, dropDatabase, type TestDatabase } from "../helpers.ts";
import { migrateSampleProducts } from "../products.ts";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../..");
const MIGRATIONS = join(root, "src/db/migrations");

/** A migrations folder holding everything up to and including `tag`. */
function migrationsUntil(tag: string): string {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta/_journal.json"), "utf8")) as {
    entries: { tag: string }[];
  };
  const index = journal.entries.findIndex((entry) => entry.tag === tag);
  const base = join(root, "tests/.tmp");
  mkdirSync(base, { recursive: true });
  const folder = mkdtempSync(join(base, "handover-"));
  mkdirSync(join(folder, "meta"));
  const entries = journal.entries.slice(0, index + 1);
  writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) cpSync(join(MIGRATIONS, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  return folder;
}

const count = async (database: TestDatabase, table: string) =>
  Number((await database.query<{ n: string }>(`select count(*) as n from ${table}`))[0]?.n ?? 0);

const exists = async (database: TestDatabase, name: string) =>
  Boolean((await database.query<{ found: boolean }>("select to_regclass($1) is not null as found", [name]))[0]?.found);

describe("migration 0021 hands the enterprise tables over", () => {
  it("keeps every pre-split row, backfills requirements and managed marks, and keeps refusing passwords", async () => {
    const database = await createDatabase();
    const folder = migrationsUntil("0020_module-events");
    try {
      await migrateCorePlatform(database.db, { migrationsFolder: folder });
      await migrateSampleProducts(database);
      await loadRepresentativeData(database);
      const before: Record<string, string[]> = {};
      for (const table of HANDOVER_TABLES) {
        before[table] = (
          await database.query<{ row: string }>(`select row_to_json(t)::text as row from core_platform.${table} t`)
        ).map((result) => result.row);
      }
      const [required] = await database.query<{ org_id: string; domain: string }>(
        "select org_id, domain from core_platform.org_domains where sso_required",
      );
      expect(required).toBeDefined();

      await migrateCorePlatform(database.db);
      // The migrate command says the moved tables are there, since nothing manages them until they're adopted.
      const warnings: string[] = [];
      await handoverNotice(database.db as never, { error: (line) => warnings.push(line) });
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(`core_platform_handover holds ${HANDOVER_TABLES.length} table(s)`);

      for (const table of HANDOVER_TABLES) {
        expect(await exists(database, `core_platform.${table}`), table).toBe(false);
        const after = (
          await database.query<{ row: string }>(
            `select row_to_json(t)::text as row from core_platform_handover.${table} t`,
          )
        ).map((result) => result.row);
        expect(after.sort(), table).toEqual((before[table] ?? []).sort());
      }
      // Foreign keys into core_platform are kept: a moved row can't point at an org that doesn't exist.
      await expect(
        database.query(
          "insert into core_platform_handover.org_domains (id, org_id, domain, verification_token) values (gen_random_uuid(), gen_random_uuid(), 'nowhere.example.com', 'token-000000000000')",
        ),
      ).rejects.toThrow(/foreign key/);

      expect(await database.query("select org_id, domain, provider from core_platform.sign_in_requirements")).toEqual([
        { org_id: required?.org_id, domain: required?.domain, provider: "sso" },
      ]);
      const [token] = await database.query<{ id: string }>("select id from core_platform_handover.scim_tokens");
      expect(await count(database, `core_platform.org_members where managed_by = 'scim:${token?.id}'`)).toBe(1);
      expect(await count(database, `core_platform.teams where managed_by = 'scim:${token?.id}'`)).toBe(1);

      const setup = createTestAuth(database);
      const refused = await browser(setup.auth).post("/sign-in/email", {
        email: `someone@${required?.domain}`,
        password: "correct horse battery staple",
      });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "SSO_REQUIRED" });
    } finally {
      rmSync(folder, { recursive: true, force: true });
      await dropDatabase(database);
    }
  });

  it("drops the empty tables and leaves no handover schema on a fresh database", async () => {
    const database = await createDatabase();
    try {
      await migrateCorePlatform(database.db);
      for (const table of HANDOVER_TABLES) expect(await exists(database, `core_platform.${table}`), table).toBe(false);
      const schemas = await database.query(
        "select 1 from information_schema.schemata where schema_name = 'core_platform_handover'",
      );
      expect(schemas).toEqual([]);
      const warnings: string[] = [];
      await handoverNotice(database.db as never, { error: (line) => warnings.push(line) });
      expect(warnings).toEqual([]);
    } finally {
      await dropDatabase(database);
    }
  });
});
