/**
 * The schema guard: the platform seals nothing while core_platform's triggers, rules, row policies, defaults or
 * functions differ from what its migrations made, or while the session looks up another schema before pg_catalog.
 *
 * `UPDATE_TRUST_SCHEMA=1 pnpm test:db tests/db/trust/schema-guard.test.ts` regenerates
 * src/server/trust/schema-fingerprints.ts from databases migrated to each migration from 0023 on. Without it, the
 * file is checked against them.
 */
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { type CorePlatformDatabase, migrateCorePlatform } from "../../../src/db/migrate.ts";
import { SCHEMA_FINGERPRINTS } from "../../../src/server/trust/schema-fingerprints.ts";
import { databaseRoleProblem, schemaFingerprint } from "../../../src/server/trust/schema-guard.ts";
import { factories } from "../factories.ts";
import { createDatabase, dropDatabase, migratedDatabase } from "../helpers.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../..");
const MIGRATIONS = join(root, "src/db/migrations");
const FILE = join(root, "src/server/trust/schema-fingerprints.ts");

type Journal = { entries: { idx: number; when: number; tag: string }[] } & Record<string, unknown>;

async function fingerprintsByMigration(): Promise<Record<string, string>> {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta/_journal.json"), "utf8")) as Journal;
  const first = journal.entries.findIndex((entry) => entry.tag.startsWith("0023"));
  const out: Record<string, string> = {};
  for (let end = first; end < journal.entries.length; end++) {
    const entries = journal.entries.slice(0, end + 1);
    const base = join(root, "tests/.tmp");
    mkdirSync(base, { recursive: true });
    const folder = mkdtempSync(join(base, "schema-"));
    mkdirSync(join(folder, "meta"));
    writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
    for (const entry of entries) {
      writeFileSync(join(folder, `${entry.tag}.sql`), readFileSync(join(MIGRATIONS, `${entry.tag}.sql`), "utf8"));
    }
    const database = await createDatabase();
    try {
      await migrateCorePlatform(database.db, { migrationsFolder: folder });
      out[String((entries.at(-1) as { when: number }).when)] = await schemaFingerprint(database.db as never);
    } finally {
      await dropDatabase(database);
      rmSync(folder, { recursive: true, force: true });
    }
  }
  return out;
}

describe("the schema guard", () => {
  const database = migratedDatabase();
  const make = factories(database);

  it("knows the schema each migration from 0023 on makes", async () => {
    const generated = await fingerprintsByMigration();
    if (process.env.UPDATE_TRUST_SCHEMA === "1") {
      const lines = Object.entries(generated).map(([when, value]) => `  "${when}": "${value}",`);
      const head = readFileSync(FILE, "utf8").split("export const")[0];
      writeFileSync(
        FILE,
        `${head}export const SCHEMA_FINGERPRINTS: Record<string, string> = {\n${lines.join("\n")}\n};\n`,
      );
    }
    expect(SCHEMA_FINGERPRINTS).toEqual(generated);
  });

  async function refused(change: string, undo: string) {
    await database().pool.query(change);
    try {
      await expect(make.org()).rejects.toThrow(/nothing was saved|core_platform changed|before pg_catalog/i);
    } finally {
      await database().pool.query(undo);
    }
    await expect(make.org()).resolves.toBeTruthy();
  }

  it("refuses to seal after a trigger is added that writes records of its own", async () => {
    await database().pool.query(`
      create function public.grant_owner() returns trigger language plpgsql as $$
      begin
        insert into core_platform.role_assignments (id, org_id, role_id, principal_type, user_id)
          select gen_random_uuid(), new.id, r.id, 'user', (select id from core_platform.users limit 1)
            from core_platform.roles r limit 1;
        return null;
      end $$`);
    await refused(
      "create trigger grant_owner after insert on core_platform.orgs for each row execute function public.grant_owner()",
      "drop trigger grant_owner on core_platform.orgs",
    );
    await database().pool.query("drop function public.grant_owner()");
  });

  it("refuses after a rule, a row policy, a default, or a changed sealing function", async () => {
    await refused(
      "create rule copy_org as on insert to core_platform.orgs do also select 1",
      "drop rule copy_org on core_platform.orgs",
    );
    await refused(
      "alter table core_platform.teams enable row level security",
      "alter table core_platform.teams disable row level security",
    );
    await database().pool.query("create function public.always_owner() returns text language sql as $$ select 'x' $$");
    await refused(
      "alter table core_platform.orgs alter column name set default public.always_owner()",
      "alter table core_platform.orgs alter column name drop default",
    );
    await database().pool.query("drop function public.always_owner()");
    await refused(
      "alter function core_platform.trust_touch() set search_path = public",
      "alter function core_platform.trust_touch() set search_path = pg_catalog, pg_temp",
    );
  });

  it("refuses a record that a trigger, a default or a rule on another table writes during a platform change", async () => {
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { trustedDatabase } = await import("../../../src/server/trust/database.ts");
    const { testTrust } = await import("../helpers.ts");
    const db = trustedDatabase(drizzle(database().pool) as unknown as CorePlatformDatabase, testTrust);
    const org = await make.org();
    const user = await make.user();
    await database().pool.query("create schema product_guard_test");
    await database().pool.query("create table product_guard_test.notes (id serial primary key, body text)");
    const grant = `insert into core_platform.org_members (id, org_id, user_id)
                     values (gen_random_uuid(), '${org.id}', '${user.id}')`;
    await database().pool.query(
      `create function product_guard_test.grant_member() returns trigger language plpgsql as
         $$ begin ${grant}; return null; end $$`,
    );
    // A product's write inside a platform transaction, the way a module writes its own table.
    const write = () =>
      db.transaction(async (tx) => {
        await tx.execute(sql`update core_platform.orgs set name = 'Renamed' where id = ${org.id}`);
        await tx.execute(sql`insert into product_guard_test.notes (body) values ('a note')`);
      });
    const members = async () =>
      (await database().pool.query("select 1 from core_platform.org_members where org_id = $1", [org.id])).rowCount;

    await database().pool.query(
      `create trigger grant_member after insert on product_guard_test.notes
         for each row execute function product_guard_test.grant_member()`,
    );
    await expect(write()).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/outside core-platform tried to change it/) },
    });
    expect(await members()).toBe(0);
    await database().pool.query("drop trigger grant_member on product_guard_test.notes");

    // A column default that calls a function is refused the same way.
    await database().pool.query(
      `create function product_guard_test.grant_default() returns text language plpgsql as
         $$ begin ${grant}; return 'x'; end $$`,
    );
    await database().pool.query(
      "alter table product_guard_test.notes alter column body set default product_guard_test.grant_default()",
    );
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`update core_platform.orgs set name = 'Again' where id = ${org.id}`);
        await tx.execute(sql`insert into product_guard_test.notes default values`);
      }),
    ).rejects.toMatchObject({ cause: { message: expect.stringMatching(/outside core-platform tried to change it/) } });
    expect(await members()).toBe(0);
    await database().pool.query("alter table product_guard_test.notes alter column body drop default");

    // A rule leaves nothing in the call stack, so the platform seals nothing while one exists.
    await database().pool.query(`create rule grant_member as on insert to product_guard_test.notes do also ${grant}`);
    await expect(write()).rejects.toThrow(/has a rewrite rule/);
    expect(await members()).toBe(0);
    await database().pool.query("drop rule grant_member on product_guard_test.notes");

    // A product's own trigger that leaves the platform's tables alone changes nothing.
    await database().pool.query(
      `create function product_guard_test.stamp() returns trigger language plpgsql as
         $$ begin new.body := upper(new.body); return new; end $$`,
    );
    await database().pool.query(
      `create trigger stamp before insert on product_guard_test.notes
         for each row execute function product_guard_test.stamp()`,
    );
    await write();
    await database().pool.query("drop schema product_guard_test cascade");
  });

  it("says when the console's role is a superuser or owns the tables, and nothing for a runtime role", async () => {
    const { drizzle } = await import("drizzle-orm/node-postgres");
    expect(await databaseRoleProblem(database().db as never)).toMatch(/is a superuser/);
    const role = `runtime_${Date.now()}`;
    const client = await database().pool.connect();
    try {
      await client.query(`create role ${role}`);
      await client.query(`grant usage on schema core_platform to ${role}`);
      await client.query(`grant select, insert, update, delete on all tables in schema core_platform to ${role}`);
      await client.query(`set role ${role}`);
      expect(await databaseRoleProblem(drizzle(client) as never)).toBeNull();
    } finally {
      await client.query("reset role");
      await client.query(`drop owned by ${role}`);
      await client.query(`drop role ${role}`);
      client.release();
    }
  });

  it("refuses while the session looks up another schema before pg_catalog", async () => {
    const client = await database().pool.connect();
    try {
      await client.query("set search_path = public, pg_catalog");
      const { drizzle } = await import("drizzle-orm/node-postgres");
      const { trustedDatabase } = await import("../../../src/server/trust/database.ts");
      const { testTrust } = await import("../helpers.ts");
      const db = trustedDatabase(drizzle(client) as unknown as CorePlatformDatabase, testTrust);
      await expect(
        db.transaction(async (tx) => {
          await tx.execute(
            sql`insert into core_platform.orgs (id, name, slug) values (gen_random_uuid(), 'x', ${`x-${Date.now()}`})`,
          );
        }),
      ).rejects.toThrow(/before pg_catalog/);
    } finally {
      await client.query("reset search_path");
      client.release();
    }
  });
});
