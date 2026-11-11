/**
 * Service account keys' request limit and the installation's own settings (specs/008-api-keys-audit-packaging,
 * data-model.md). The rate table holds only the current minute per key; refusals are counted per hour (research R6).
 */
import { sql } from "drizzle-orm";
import { boolean, check, integer, primaryKey, timestamp, uuid } from "drizzle-orm/pg-core";

import { apiKeys } from "./access";
import { corePlatform, updatedAt } from "./columns";
import { AUDIT_RETENTION_DAYS } from "./constants";

export const apiKeyRate = corePlatform.table(
  "api_key_rate",
  {
    keyId: uuid("key_id")
      .primaryKey()
      .references(() => apiKeys.id, { onDelete: "cascade" }),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull(),
  },
  (t) => [check("api_key_rate_count_valid", sql`${t.count} >= 0`)],
);

export const apiKeyRefusals = corePlatform.table(
  "api_key_refusals",
  {
    keyId: uuid("key_id")
      .notNull()
      .references(() => apiKeys.id, { onDelete: "cascade" }),
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    count: integer("count").notNull(),
  },
  (t) => [primaryKey({ columns: [t.keyId, t.hour] }), check("api_key_refusals_count_valid", sql`${t.count} >= 1`)],
);

/** One row (id = true). Migration 0017 inserts it. */
export const installationSettings = corePlatform.table(
  "installation_settings",
  {
    id: boolean("id").primaryKey().default(true),
    /** Retention for installation-level audit records, in days; NULL means forever (FR-022). */
    auditRetentionDays: integer("audit_retention_days"),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("installation_settings_single_row", sql`${t.id}`),
    check(
      "installation_settings_audit_retention_days_allowed",
      sql`${t.auditRetentionDays} is null or ${t.auditRetentionDays} in (${sql.raw(AUDIT_RETENTION_DAYS.join(", "))})`,
    ),
  ],
);
