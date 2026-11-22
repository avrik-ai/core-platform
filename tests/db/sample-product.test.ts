/** US2: products reference platform records from their own schemas and run their own migrations (SC-007). */
import { apps, newId, orgs } from "@avrik-ai/core-platform/db";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { migratedDatabase } from "./helpers.ts";
import { fixturesFolder, migrateSampleProducts, SAMPLE_PRODUCTS } from "./products.ts";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

describe("two products sharing one database", () => {
  const database = migratedDatabase();
  let platformHistory: unknown[] = [];

  it("migrate after the platform, each keeping its own history (FR-023, SC-007)", async () => {
    platformHistory = await database().query("select * from core_platform.__core_platform_migrations order by id");

    await migrateSampleProducts(database());

    expect(await database().query("select * from core_platform.__core_platform_migrations order by id")).toEqual(
      platformHistory,
    );
    for (const product of SAMPLE_PRODUCTS) {
      const history = await database().query(`select hash from ${product.schema}.__${product.schema}_migrations`);
      expect(history).toHaveLength(1);
    }
    const insightsTables = await database().query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'insights' order by 1",
    );
    expect(insightsTables.map((row) => row.table_name)).toEqual(["__insights_migrations", "data_sources"]);
  });

  it("leave core_platform as the one platform schema, alongside each product's own", async () => {
    const schemas = await database().query<{ nspname: string }>(
      "select nspname from pg_namespace where nspname in ('core_platform', 'insights', 'compliance') order by 1",
    );
    expect(schemas.map((row) => row.nspname)).toEqual(["compliance", "core_platform", "insights"]);
  });

  it("can't reference an App that doesn't exist (FR-018)", async () => {
    await expect(
      database().query("insert into insights.data_sources (id, app_id, name) values ($1, $2, 'Warehouse')", [
        newId(),
        newId(),
      ]),
    ).rejects.toMatchObject({ code: "23503" });

    const orgId = newId();
    const appId = newId();
    await database().db.insert(orgs).values({ id: orgId, name: "Acme", slug: "acme" });
    await database().db.insert(apps).values({ id: appId, orgId, name: "Analytics", slug: "analytics" });
    await database().query("insert into insights.data_sources (id, app_id, name) values ($1, $2, 'Warehouse')", [
      newId(),
      appId,
    ]);
  });

  it("store each module's App settings separately, with no platform table changes (FR-003)", async () => {
    const [app] = await database().db.select().from(apps).limit(1);
    if (!app) throw new Error("No App");
    await database()
      .db.update(apps)
      .set({ moduleConfig: { insights: { rowLimit: 1000 }, compliance: { mode: "audit" } } })
      .where(eq(apps.id, app.id));
    await database()
      .db.update(apps)
      .set({ moduleConfig: sql`jsonb_set(${apps.moduleConfig}, '{insights}', '{"rowLimit": 50}')` })
      .where(eq(apps.id, app.id));

    const [updated] = await database().db.select().from(apps).where(eq(apps.id, app.id));
    expect(updated?.moduleConfig).toEqual({ insights: { rowLimit: 50 }, compliance: { mode: "audit" } });
  });
});

describe("a product's migration tooling", () => {
  it("proposes no change to platform tables (FR-020)", () => {
    // Inside the repository and outside node_modules, so the product can import @avrik-ai/core-platform/db by name.
    mkdirSync(join(root, "tests/.tmp"), { recursive: true });
    const work = mkdtempSync(join(root, "tests/.tmp/sample-product-"));
    try {
      cpSync(join(fixturesFolder, "sample-product"), work, { recursive: true });
      const before = readdirSync(join(work, "migrations"));
      const output = execFileSync(join(root, "node_modules/.bin/drizzle-kit"), ["generate"], {
        cwd: work,
        encoding: "utf8",
      });
      expect(output).toContain("No schema changes");
      expect(readdirSync(join(work, "migrations"))).toEqual(before);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
