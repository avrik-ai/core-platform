/** Every mutable table keeps updated_at current (data-model.md, migration 0001_updated-at). */
import { describe, expect, it } from "vitest";

import { migratedDatabase } from "./helpers.ts";

describe("updated_at", () => {
  const database = migratedDatabase();

  it("has a set_updated_at trigger on every table with an updated_at column", async () => {
    const missing = await database().query<{ table_name: string }>(`
      select c.table_name from information_schema.columns c
       where c.table_schema = 'core_platform' and c.column_name = 'updated_at'
         and not exists (
           select 1 from pg_trigger t
            where t.tgrelid = ('core_platform.' || c.table_name)::regclass and t.tgname = c.table_name || '_set_updated_at')`);
    expect(missing).toEqual([]);
  });

  it("moves forward when a row changes", async () => {
    const [org] = await database().query<{ id: string; updated_at: Date }>(
      "insert into core_platform.orgs (id, name, slug) values (gen_random_uuid(), 'Acme', 'acme-updated') returning id, updated_at",
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    const [changed] = await database().query<{ updated_at: Date }>(
      "update core_platform.orgs set name = 'Acme 2' where id = $1 returning updated_at",
      [org?.id],
    );
    expect(changed?.updated_at.getTime()).toBeGreaterThan(org?.updated_at.getTime() ?? 0);
  });
});
