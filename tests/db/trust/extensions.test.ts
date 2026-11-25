/**
 * The extension points for keys and sealing: a key provider is asked once, and keeps nothing waiting on it; an
 * extension's own access table is sealed and checked like the platform's.
 */
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { pgSchema, text, uuid } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import type { CorePlatformDatabase } from "../../../src/db/migrate.ts";
import { trustedDatabase } from "../../../src/server/trust/database.ts";
import { parseKeyring } from "../../../src/server/trust/keys.ts";
import { registerSealedTables, type SealedTableDefinition } from "../../../src/server/trust/registry.ts";
import { createTrustRuntime } from "../../../src/server/trust/runtime.ts";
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
    for (const statement of sealedTableTriggersSql([definition]).split("--> statement-breakpoint")) {
      if (statement.trim()) await database().query(statement);
    }
    const keys = await testTrust.keys();
    const org = await make.org();
    const db = database().db as unknown as CorePlatformDatabase;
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
});
