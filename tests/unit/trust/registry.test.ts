import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import * as schema from "../../../src/db/schema";
import { SEALED_TABLES, UNSEALED_TABLES } from "../../../src/server/trust/registry";
import { CREDENTIAL_GROUP_INDEXES, TOUCH_FUNCTION_SQL, trustTriggersSql } from "../../../src/server/trust/triggers";
import { readFileSync } from "node:fs";

const TRUST_OWN = ["trust_meta", "trust_keys"];

describe("the sealed table registry", () => {
  it("decides, for every platform table, whether it's sealed", () => {
    const tables = Object.values(schema)
      .filter((value) => is(value, PgTable))
      .map((table) => getTableName(table as PgTable));
    const sealed = new Set(SEALED_TABLES.map((table) => table.name));
    const undecided = tables.filter(
      (name) => !sealed.has(name) && !(name in UNSEALED_TABLES) && !TRUST_OWN.includes(name),
    );
    expect(undecided).toEqual([]);
  });

  it("puts every column of a sealed table in the seal or in the excluded list, with a reason", () => {
    for (const table of SEALED_TABLES) {
      expect(table.columns.seal, `${table.name} has a seal column`).toBeDefined();
      for (const [property, reason] of Object.entries(table.excluded)) {
        expect(table.columns[property], `${table.name}.${property} exists`).toBeDefined();
        expect(reason.length).toBeGreaterThan(5);
      }
      const covered = new Set([...table.sealed, ...Object.keys(table.excluded), "seal"]);
      expect(Object.keys(table.columns).filter((property) => !covered.has(property))).toEqual([]);
      expect(table.primaryKey.length, `${table.name} has a primary key`).toBeGreaterThan(0);
      for (const property of table.primaryKey) expect(table.sealed).toContain(property);
    }
  });

  it("leaves updated_at out of every seal, since its trigger sets it on every update", () => {
    for (const table of SEALED_TABLES) {
      if (table.columns.updatedAt) expect(table.excluded.updatedAt, table.name).toBeDefined();
    }
  });

  it("matches the triggers the migration installs", () => {
    // 0023 installed the first tables' triggers; tables sealed later get theirs in a later migration.
    const migrations = [
      "0023_trust.sql",
      "0024_sealed-sessions.sql",
      "0027_published-data.sql",
      "0028_sealed-extension-tables.sql",
      "0032_identity-providers.sql",
    ]
      .map((file) => readFileSync(`src/db/migrations/${file}`, "utf8"))
      .join("\n");
    const migration = readFileSync("src/db/migrations/0023_trust.sql", "utf8");
    expect(migration).toContain(
      trustTriggersSql(
        SEALED_TABLES.filter(
          (table) =>
            ![
              "sessions",
              "backend_identities",
              "org_domains",
              "sso_providers",
              "scim_tokens",
              "sealed_extension_tables",
            ].includes(table.name),
        ),
      ),
    );
    for (const table of SEALED_TABLES) expect(migrations, table.name).toContain(trustTriggersSql([table]));
    // The function is the one the latest migration that replaces it wrote.
    expect(readFileSync("src/db/migrations/0029_sealing-callers.sql", "utf8")).toContain(TOUCH_FUNCTION_SQL);
    for (const index of CREDENTIAL_GROUP_INDEXES) expect(migration).toContain(index);
  });
});
