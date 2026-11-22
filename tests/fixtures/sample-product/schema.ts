/** A minimal product, "insights", with its own schema that references platform Apps (contracts/product-integration.md). */
import { apps } from "@avrik-ai/core-platform/db";
import { pgSchema, text, uuid } from "drizzle-orm/pg-core";

export const insights = pgSchema("insights");

export const dataSources = insights.table("data_sources", {
  id: uuid("id").primaryKey(),
  appId: uuid("app_id")
    .notNull()
    .references(() => apps.id),
  name: text("name").notNull(),
});
