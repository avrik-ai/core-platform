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
import { schemaFingerprint } from "../../../src/server/trust/schema-guard.ts";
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
      await expect(make.org()).rejects.toThrow(/Nothing was saved|core_platform changed|before pg_catalog/);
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
      "alter function core_platform.trust_touch() reset search_path",
    );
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
