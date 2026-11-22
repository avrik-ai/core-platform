/**
 * A product's server module that uses platform records (FR-021). test-consumer type-checks it with drizzle-orm
 * installed and pg missing, as for a product that queries through the Aurora Data API.
 */
import { type App, apps, type NewApp, newId, notRemoved } from "@avrik-ai/core-platform/db";
import { pgSchema, text, uuid } from "drizzle-orm/pg-core";

export const product = pgSchema("consumer_product");

export const reports = product.table("reports", {
  id: uuid("id").primaryKey(),
  appId: uuid("app_id")
    .notNull()
    .references(() => apps.id),
  title: text("title").notNull(),
});

export function newApp(orgId: string, slug: string): NewApp {
  return { id: newId(), orgId, name: slug, slug };
}

export const activeApps = notRemoved(apps);

export type ReportApp = Pick<App, "id" | "slug">;
