/** Running the sample products' migrations, as a product's deploy step would (contracts/product-integration.md). */
import { migrate } from "drizzle-orm/node-postgres/migrator";

import type { TestDatabase } from "./helpers.ts";
import { resolve } from "node:path";

export const SAMPLE_PRODUCTS = [
  { schema: "insights", folder: "sample-product" },
  { schema: "compliance", folder: "sample-product-compliance" },
] as const;

export const fixturesFolder = resolve(import.meta.dirname, "../fixtures");

export async function migrateSampleProducts(database: TestDatabase) {
  for (const product of SAMPLE_PRODUCTS) {
    await migrate(database.db, {
      migrationsFolder: resolve(fixturesFolder, product.folder, "migrations"),
      migrationsSchema: product.schema,
      migrationsTable: `__${product.schema}_migrations`,
    });
  }
}
