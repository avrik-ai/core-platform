/**
 * The platform's own record of its protection (src/server/trust): whether the installation is protected, and which
 * installation key versions it has used. Neither holds a secret.
 */
import { sql } from "drizzle-orm";
import { boolean, check, integer, jsonb, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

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

/**
 * The audit log's chain (src/server/audit/segments.ts): per org, or the installation (`scope` "install"), consecutive
 * segments of records, each holding every record's keyed checksum and chained to the one before. Append-only.
 */
export const auditSegments = corePlatform.table(
  "audit_segments",
  {
    scope: text("scope").notNull(),
    number: integer("number").notNull(),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull(),
    lastId: text("last_id").notNull(),
    /** [record id, its time in milliseconds, its checksum], in (time, id) order. */
    records: jsonb("records").$type<[string, number, string][]>().notNull(),
    /** HMAC over the previous segment's chain, this segment's scope, number and records. */
    chain: text("chain").notNull(),
    /** Records written before the installation was protected, chained by `trust upgrade`. */
    preProtection: boolean("pre_protection").notNull().default(false),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "audit_segments_pk", columns: [t.scope, t.number] })],
);
