// @vitest-environment node
/**
 * Better Auth's tables are ours (research R2). For the plugins createCorePlatformAuth configures, every model and
 * field Better Auth expects must exist in our Drizzle tables, with a compatible type, and nullable wherever Better
 * Auth may leave it out. A Better Auth upgrade that adds a required field fails here instead of at sign-in.
 */
import { getSchema } from "better-auth/db";
import { getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { createCorePlatformAuth } from "../../src/server/auth/create-auth.ts";
import { AUTH_SCHEMA, internalsOf } from "../../src/server/auth/internals.ts";
import { consoleMailer } from "../../src/server/auth/mailer.ts";

/**
 * Columns deliberately stricter than Better Auth's field, each with why Better Auth never leaves it out here.
 */
const STRICTER: Record<string, string> = {
  "ssoProvider.organizationId":
    "every provider belongs to one org; only the CLI creates providers, and the plugin's registration endpoints are off",
};

/** Better Auth's field types, and the Drizzle data types that can hold them. */
const BETTER_AUTH_TO_DRIZZLE: Record<string, string[]> = {
  string: ["string"],
  boolean: ["boolean"],
  date: ["date"],
  number: ["number", "bigint"],
};

describe("Better Auth's schema matches our tables", () => {
  const auth = createCorePlatformAuth({
    db: drizzle.mock() as never,
    baseURL: "http://localhost:3100",
    secret: "unit-test-secret-that-is-at-least-32-characters",
    mailer: consoleMailer(),
  });
  const schema = getSchema(internalsOf(auth).options as never);
  const tables = AUTH_SCHEMA as Record<string, PgTable>;

  it("has a table for every model", () => {
    expect(Object.keys(schema).filter((model) => !tables[model])).toEqual([]);
  });

  for (const [model, definition] of Object.entries(schema)) {
    it(`${model}: every field exists, with a compatible type and requiredness`, () => {
      const table = tables[model];
      if (!table) return;
      const columns = getTableColumns(table) as Record<string, PgColumn>;
      const problems: string[] = [];
      for (const [field, attribute] of Object.entries(definition.fields)) {
        const name = attribute.fieldName && attribute.fieldName !== field ? attribute.fieldName : field;
        const column = columns[name];
        if (!column) {
          problems.push(`${field}: no column`);
          continue;
        }
        const expected = BETTER_AUTH_TO_DRIZZLE[String(attribute.type)] ?? [String(attribute.type)];
        if (!expected.includes(column.dataType)) {
          problems.push(`${field}: Better Auth's ${String(attribute.type)}, our ${column.dataType}`);
        }
        if (attribute.required === false && column.notNull && !column.hasDefault && !STRICTER[`${model}.${field}`]) {
          problems.push(`${field}: Better Auth may leave it out, but our column is NOT NULL with no default`);
        }
      }
      expect(problems).toEqual([]);
    });
  }
});
