/**
 * The notes module's own schema (feature 002's product rules, docs/database.md): its own Postgres schema, referring to
 * platform records with foreign keys, and never adding columns to platform tables.
 */
import { apps, orgs, users } from "@avrik-ai/core-platform/db";
import { index, pgSchema, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const notes = pgSchema("notes");

export const notebooks = notes.table(
  "notebooks",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    appId: uuid("app_id")
      .notNull()
      .references(() => apps.id),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("notebooks_app_idx").on(t.appId)],
);

export const noteRows = notes.table(
  "notes",
  {
    id: uuid("id").primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    appId: uuid("app_id")
      .notNull()
      .references(() => apps.id),
    notebookId: uuid("notebook_id")
      .notNull()
      .references(() => notebooks.id),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    visibility: text("visibility").notNull().default("shared"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("notes_app_idx").on(t.appId, t.createdAt)],
);
