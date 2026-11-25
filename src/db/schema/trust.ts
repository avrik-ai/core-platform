/**
 * The platform's own record of its protection (src/server/trust): whether the installation is protected, and which
 * installation key versions it has used. Neither holds a secret.
 */
import { sql } from "drizzle-orm";
import { boolean, check, integer, jsonb, text, timestamp } from "drizzle-orm/pg-core";

import { corePlatform } from "./columns";

export const trustMeta = corePlatform.table(
  "trust_meta",
  {
    id: boolean("id").primaryKey().default(true),
    /** Set by `core-platform trust upgrade` once every record is sealed. The console refuses to start while null. */
    protectedAt: timestamp("protected_at", { withTimezone: true }),
    /** Which upgrade steps are done, so an interrupted upgrade picks up where it stopped. */
    upgradeProgress: jsonb("upgrade_progress").$type<Record<string, unknown>>().notNull().default({}),
    /** After this, a password still in the format from before protection no longer signs in. */
    passwordDeadline: timestamp("password_deadline", { withTimezone: true }),
  },
  (t) => [check("trust_meta_one_row", sql`${t.id}`)],
);

export const trustKeys = corePlatform.table("trust_keys", {
  version: integer("version").primaryKey(),
  /** Tells whether a configured key is this installation's (src/server/trust/keys.ts). Not secret. */
  checkValue: text("check_value").notNull(),
  /** The root public value for this version, for display. Backends never read it from here. */
  rootPublic: text("root_public").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
});
