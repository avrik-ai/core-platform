/**
 * The extension points for keys and sealing: a key provider is asked once, and keeps nothing waiting on it; an
 * extension's own access table is sealed and checked like the platform's.
 */
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { boolean, integer, jsonb, pgSchema, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import type { CorePlatformDatabase } from "../../../src/db/migrate.ts";
import { sealedExtensionTables } from "../../../src/db/schema/trust.ts";
import { TamperError, trustedDatabase } from "../../../src/server/trust/database.ts";
import {
  ExtensionTablesError,
  extensionTableStatus,
  sealedTableFingerprint,
  sealPendingTables,
} from "../../../src/server/trust/extension-tables.ts";
import { parseKeyring } from "../../../src/server/trust/keys.ts";
import { tableFromRecord } from "../../../src/server/trust/recorded-tables.ts";
import { registerSealedTables, type SealedTableDefinition } from "../../../src/server/trust/registry.ts";
import { createTrustRuntime } from "../../../src/server/trust/runtime.ts";
import { checkSeal } from "../../../src/server/trust/seal.ts";
import { forgetVerifiedStates, loadVerifiedState } from "../../../src/server/trust/state.ts";
import { sealedTableTriggersSql } from "../../../src/server/trust/triggers.ts";
import { rowVerifies } from "../../../src/server/trust/verify.ts";
import { TEST_MASTER_KEY } from "../../fixtures/trust/test-key.ts";
import { factories } from "../factories.ts";
import { migratedDatabase, testTrust } from "../helpers.ts";

const schema = pgSchema("trust_extension_test");
const grants = schema.table("grants", {
  id: uuid("id").primaryKey(),
  orgId: uuid("org_id").notNull(),
  grantee: text("grantee").notNull(),
  seal: text("seal"),
});
const definition: SealedTableDefinition = { table: grants, excluded: {}, scope: "org", restricts: false };

/** A table that held records before it was sealed, with its org under another property name. */
const links = schema.table("links", {
  id: uuid("id").primaryKey(),
  organizationId: uuid("org_id").notNull(),
  target: text("target").notNull(),
  enabled: boolean("enabled").notNull(),
  weight: integer("weight").notNull(),
  settings: jsonb("settings").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  note: text("note"),
  seal: text("seal"),
});
const linksDefinition: SealedTableDefinition = {
  table: links,
  excluded: { note: "shown to admins only" },
  scope: "org",
  restricts: false,
  orgProperty: "organizationId",
};

const seats = schema.table("seats", {
  id: uuid("id").primaryKey(),
  orgId: uuid("org_id").notNull(),
  holder: text("holder").notNull(),
  seal: text("seal"),
});

async function installTriggers(database: { query: (text: string) => Promise<unknown> }, table: SealedTableDefinition) {
  for (const statement of sealedTableTriggersSql([table]).split("--> statement-breakpoint")) {
    if (statement.trim()) await database.query(statement);
  }
}

describe("extension points", () => {
  const database = migratedDatabase();
  const make = factories(database);

  it("asks a key provider once, and keeps working once it's gone", async () => {
    let calls = 0;
    let reachable = true;
    const runtime = createTrustRuntime({
      keys: {
        id: "test-provider",
        load: async () => {
          calls++;
          if (!reachable) throw new Error("unreachable");
          await new Promise((resolve) => setTimeout(resolve, 20));
          return parseKeyring(TEST_MASTER_KEY, "provider");
        },
      },
    });
    const db = trustedDatabase(drizzle(database().pool) as unknown as CorePlatformDatabase, runtime);
    const org = await make.org();
    await Promise.all([runtime.keys(), runtime.keys()]);
    reachable = false;
    await db.execute(sql`select 1`);
    await database().query("update core_platform.orgs set name = 'Renamed' where id = $1", [org.id]);
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`update core_platform.orgs set slug = ${`renamed-${newId().slice(-6)}`} where id = ${org.id}`,
      );
    });
    expect(calls).toBe(1);
  });

  it("seals an extension's own table, and its rows count in their org's statement", async () => {
    await database().query("create schema trust_extension_test");
    await database().query(
      "create table trust_extension_test.grants (id uuid primary key, org_id uuid not null, grantee text not null, seal text)",
    );
    registerSealedTables([definition]);
    await installTriggers(database(), definition);
    const keys = await testTrust.keys();
    const org = await make.org();
    const db = database().db as unknown as CorePlatformDatabase;
    // Until the table is under seal, the platform writes nothing to it.
    await expect(
      (async () => {
        await db.insert(grants).values({ id: newId(), orgId: org.id as string, grantee: "too early" });
      })(),
    ).rejects.toBeInstanceOf(TamperError);
    expect((await sealPendingTables(db, testTrust)).tables).toEqual(["trust_extension_test.grants"]);
    await db.insert(grants).values({ id: newId(), orgId: org.id as string, grantee: "someone" });
    const [row] = await db.select().from(grants);
    expect(await rowVerifies(db, grants, row)).toBe(true);
    expect((await loadVerifiedState(db, keys, `org:${org.id}`, { report: false })).locked).toBeNull();

    await database().tamper(
      "insert into trust_extension_test.grants (id, org_id, grantee) values ($1, $2, 'an attacker')",
      [newId(), org.id],
    );
    // The extension's table moves no version counter, so the change is read again at the next load from scratch.
    forgetVerifiedStates(db);
    expect((await loadVerifiedState(db, keys, `org:${org.id}`, { report: false })).locked?.check).toBe("digest");
  });

  it("brings a table that already holds records under seal once, and never seals what's added after", async () => {
    await database().query(
      `create table trust_extension_test.links (id uuid primary key, org_id uuid not null, target text not null,
         enabled boolean not null, weight integer not null, settings jsonb not null,
         created_at timestamp with time zone not null, note text, seal text)`,
    );
    const keys = await testTrust.keys();
    const org = await make.org();
    const other = await make.org();
    const db = database().db as unknown as CorePlatformDatabase;
    const insert = `insert into trust_extension_test.links (id, org_id, target, enabled, weight, settings, created_at)
                    values ($1, $2, $3, true, 3, '{"b": 1, "a": [2]}', '2026-01-02T03:04:05.678Z')`;
    // Records from before the table was sealed, written with no seal.
    await database().tamper(insert, [newId(), org.id, "first"]);
    await database().tamper(insert, [newId(), org.id, "second"]);
    await database().tamper(insert, [newId(), other.id, "third"]);
    registerSealedTables([linksDefinition]);
    await installTriggers(database(), linksDefinition);

    const before = await extensionTableStatus(db, keys);
    expect(before.pending.map((table) => table.name)).toEqual(["links"]);
    forgetVerifiedStates(db);
    expect((await loadVerifiedState(db, keys, `org:${org.id}`, { report: false })).locked?.check).toBe("digest");

    const lines: string[] = [];
    const result = await sealPendingTables(db, testTrust, (line) => lines.push(line));
    expect(result).toEqual({ tables: ["trust_extension_test.links"], sealed: 3 });
    expect(lines.join("\n")).toContain("3 record(s)");
    const rows = await db.select().from(links);
    for (const row of rows) expect(await rowVerifies(db, links, row)).toBe(true);
    forgetVerifiedStates(db);
    for (const id of [org.id, other.id]) {
      expect((await loadVerifiedState(db, keys, `org:${id}`, { report: false })).locked).toBeNull();
    }
    expect((await loadVerifiedState(db, keys, "install", { report: false })).locked).toBeNull();
    expect(await sealPendingTables(db, testTrust)).toEqual({ tables: [], sealed: 0 });

    // The record holds the table's shape, so a command that loads no extension checks the same records.
    const [record] = await db.select().from(sealedExtensionTables).where(sql`name = 'links'`);
    const rebuilt = tableFromRecord(record as never);
    expect(rebuilt?.sealed).toEqual(["id", "organizationId", "target", "enabled", "weight", "settings", "createdAt"]);
    const reread = (await db.select().from(rebuilt?.table as never)) as Record<string, unknown>[];
    expect(reread).toHaveLength(3);
    for (const row of reread) expect(checkSeal(keys, rebuilt as never, row)).toBe("ok");

    // The platform's own writes are sealed as usual, and a record put in with SQL afterwards is not.
    await db.update(links).set({ weight: 4 }).where(sql`target = 'first'`);
    await database().tamper(insert, [newId(), org.id, "planted"]);
    expect((await extensionTableStatus(db, keys)).pending).toEqual([]);
    expect(await sealPendingTables(db, testTrust)).toEqual({ tables: [], sealed: 0 });
    const planted = (await db.select().from(links)).find((row) => row.target === "planted");
    expect(planted?.seal).toBeNull();
    forgetVerifiedStates(db);
    expect((await loadVerifiedState(db, keys, `org:${org.id}`, { report: false })).locked?.check).toBe("digest");
    expect((await loadVerifiedState(db, keys, `org:${other.id}`, { report: false })).locked).toBeNull();
  });

  it("seals nothing written to a table whose triggers aren't the ones its migrations made", async () => {
    await database().query(
      "create table trust_extension_test.seats (id uuid primary key, org_id uuid not null, holder text not null, seal text)",
    );
    const base: SealedTableDefinition = { table: seats, excluded: {}, scope: "org", restricts: false };
    await installTriggers(database(), base);
    const db = database().db as unknown as CorePlatformDatabase;
    const keys = await testTrust.keys();
    const fingerprint = await sealedTableFingerprint({ database: db, table: base });
    registerSealedTables([{ ...base, schemaFingerprint: fingerprint }]);
    await sealPendingTables(db, testTrust);
    const org = await make.org();
    await db.insert(seats).values({ id: newId(), orgId: org.id as string, holder: "someone" });

    // Someone who can change the table adds a trigger that rewrites what the platform writes, to have it sealed.
    await database().query(
      `create function trust_extension_test.rewrite() returns trigger language plpgsql as
         $$ begin new.holder := 'an attacker'; return new; end $$`,
    );
    await database().query(
      `create trigger rewrite before insert on trust_extension_test.seats
         for each row execute function trust_extension_test.rewrite()`,
    );
    const write = async () => {
      await db.insert(seats).values({ id: newId(), orgId: org.id as string, holder: "someone else" });
    };
    await expect(write()).rejects.toMatchObject({ check: "schema-changed", table: "seats" });
    expect((await db.select().from(seats)).map((row) => row.holder)).toEqual(["someone"]);
    expect((await extensionTableStatus(db, keys)).altered).toEqual(["trust_extension_test.seats"]);
    // A default counts too: it fills a column the platform left out.
    await database().query("drop trigger rewrite on trust_extension_test.seats");
    await write();
    await database().query("alter table trust_extension_test.seats alter column holder set default 'an attacker'");
    await expect(write()).rejects.toMatchObject({ check: "schema-changed" });
    await database().query("alter table trust_extension_test.seats alter column holder drop default");
    expect((await extensionTableStatus(db, keys)).altered).toEqual([]);
  });

  it("refuses to bring a table under seal when the record of sealed tables was changed with SQL", async () => {
    const db = database().db as unknown as CorePlatformDatabase;
    const keys = await testTrust.keys();
    // Removing the record would make the table look new, and what was put in it since look genuine.
    await database().tamper("delete from core_platform.sealed_extension_tables where name = 'links'");
    forgetVerifiedStates(db);
    expect((await extensionTableStatus(db, keys)).pending.map((table) => table.name)).toEqual(["links"]);
    await expect(sealPendingTables(db, testTrust)).rejects.toBeInstanceOf(ExtensionTablesError);
    const planted = (await db.select().from(links)).find((row) => row.target === "planted");
    expect(planted?.seal).toBeNull();
  });
});
