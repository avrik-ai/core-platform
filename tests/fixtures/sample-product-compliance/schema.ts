/** A second product, "compliance", sharing the database with insights. */
import { orgs } from "@avrik-ai/core-platform/db";
import { pgSchema, text, uuid } from "drizzle-orm/pg-core";

export const compliance = pgSchema("compliance");

export const findings = compliance.table("findings", {
  id: uuid("id").primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => orgs.id),
  summary: text("summary").notNull(),
});
