/**
 * `withSealedSql`: SQL written through it is sealed like the platform's own writes, so it verifies and grants what it
 * says; the same SQL written plainly is refused; and a failure rolls everything back.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import type { CorePlatformDatabase } from "../../../src/db/migrate.ts";
import { trustedDatabase } from "../../../src/server/trust/database.ts";
import { withSealedSql } from "../../../src/server/trust/sealed-sql.ts";
import { loadVerifiedState } from "../../../src/server/trust/state.ts";
import { migratedDatabase, testTrust } from "../helpers.ts";

describe("withSealedSql", () => {
  const database = migratedDatabase();

  it("seals what it writes, so the org verifies", async () => {
    const id = newId();
    const keys = testTrust.provider;
    const rows = await withSealedSql(
      database().pool,
      async (query) => {
        await query("insert into core_platform.orgs (id, name, slug) values ($1, $2, $3)", [id, "Sealed", `s-${id}`]);
        return query<{ seal: string | null }>("select seal from core_platform.orgs where id = $1", [id]);
      },
      { keys },
    );
    expect(rows).toHaveLength(1);
    const db = trustedDatabase(drizzle(database().pool) as unknown as CorePlatformDatabase, testTrust);
    const state = await loadVerifiedState(db, await testTrust.keys(), `org:${id}`, { report: false });
    expect(state.locked).toBeNull();
    expect(state.failures).toEqual([]);
  });

  it("is the only way the same SQL is accepted, and rolls back on failure", async () => {
    const id = newId();
    await expect(
      database().pool.query("insert into core_platform.orgs (id, name, slug) values ($1, $2, $3)", [
        id,
        "Plain",
        `p-${id}`,
      ]),
    ).rejects.toThrow(/sealed/);
    await expect(
      withSealedSql(
        database().pool,
        async (query) => {
          await query("insert into core_platform.orgs (id, name, slug) values ($1, $2, $3)", [id, "Half", `h-${id}`]);
          throw new Error("stop");
        },
        { keys: testTrust.provider },
      ),
    ).rejects.toThrow("stop");
    expect(await database().query("select id from core_platform.orgs where id = $1", [id])).toEqual([]);
  });
});
