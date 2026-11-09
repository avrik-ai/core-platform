/**
 * US6: the read-only role documented in docs/database.md, section 4, run exactly as written (FR-035). Roles belong to
 * the whole server, so each name gets a unique suffix and is dropped afterward.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { migrateCorePlatform } from "../../src/db/migrate.ts";
import { outcome } from "./factories.ts";
import { createDatabase, databaseUrl, dropDatabase, PLATFORM_TABLES, type TestDatabase, withAdmin } from "./helpers.ts";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const suffix = randomBytes(4).toString("hex");
const roles = {
  migrator: `core_platform_migrator_${suffix}`,
  reader: `core_platform_reader_${suffix}`,
  service: `insights_api_${suffix}`,
};
const password = randomBytes(12).toString("hex");

/** The SQL block from docs/database.md section 4, with this test's role names. */
function documentedSql(): string {
  const doc = readFileSync(resolve(import.meta.dirname, "../../docs/database.md"), "utf8");
  const section = doc.slice(doc.indexOf("## 4."), doc.indexOf("## 5."));
  const sql = section.match(/```sql\n([\s\S]+?)```/)?.[1];
  if (!sql) throw new Error("docs/database.md section 4 has no SQL block");
  return sql
    .replaceAll("core_platform_migrator", roles.migrator)
    .replaceAll("core_platform_reader", roles.reader)
    .replaceAll("insights_api", roles.service)
    .replaceAll("'...'", `'${password}'`);
}

function connectAs(database: TestDatabase, role: string, secret: string) {
  const url = new URL(databaseUrl(database.name));
  url.username = role;
  url.password = secret;
  return new pg.Pool({ connectionString: url.toString(), max: 2 });
}

describe("the documented read-only role", () => {
  let database: TestDatabase;
  let migrator: pg.Pool;
  let service: pg.Pool;

  beforeAll(async () => {
    database = await createDatabase();
    const migratorPassword = randomBytes(12).toString("hex");
    await withAdmin(async (admin) => {
      await admin.query(`CREATE ROLE ${roles.migrator} LOGIN PASSWORD '${migratorPassword}'`);
      await admin.query(`GRANT CREATE ON DATABASE ${database.name} TO ${roles.migrator}`);
    });
    migrator = connectAs(database, roles.migrator, migratorPassword);
    await migrateCorePlatform(drizzle(migrator));

    await database.query(documentedSql());
    service = connectAs(database, roles.service, password);
  });

  afterAll(async () => {
    await service?.end();
    await migrator?.end();
    if (database) await dropDatabase(database);
    await withAdmin(async (admin) => {
      for (const role of [roles.service, roles.reader, roles.migrator])
        await admin.query(`DROP ROLE IF EXISTS ${role}`);
    });
  });

  it.each(PLATFORM_TABLES)("can read core_platform.%s", async (table) => {
    await expect(service.query(`select * from core_platform.${table} limit 1`)).resolves.toBeDefined();
  });

  it.each([
    [
      "insert",
      "insert into core_platform.module_registry (id, module_id, version) values (gen_random_uuid(), 'x', '1.0.0')",
    ],
    ["update", "update core_platform.orgs set name = 'x'"],
    ["delete", "delete from core_platform.users"],
    ["create a table", "create table core_platform.intruder (id int)"],
    ["alter a table", "alter table core_platform.orgs add column intruder text"],
    [
      "write an audit record",
      "insert into core_platform.audit_log (id, kind, actor_type, action, source) values (gen_random_uuid(), 'admin_change', 'system', 'x', 'x')",
    ],
  ])("can't %s", async (_label, sql) => {
    expect(await outcome(service.query(sql))).toBe("42501");
  });

  it("can read a table that a later migration adds, with no further grants", async () => {
    await migrator.query("create table core_platform.added_later (id int primary key)");
    await migrator.query("insert into core_platform.added_later values (1)");
    const result = await service.query("select id from core_platform.added_later");
    expect(result.rows).toEqual([{ id: 1 }]);
  });
});
