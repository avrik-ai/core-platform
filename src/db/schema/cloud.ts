/**
 * Cloud accounts (specs/006-cloud-accounts/data-model.md): connection attempts, the Apps an account is available to,
 * and check results. The new columns on cloud_accounts live in apps.ts, and connection setup's on orgs in identity.ts.
 * Temporary access is never stored (research R9).
 */
import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { apps, cloudAccounts } from "./apps";
import { corePlatform, createdAt, id, maxLengthCheck, nameCheck, oneOfCheck, seal, updatedAt } from "./columns";
import {
  CLOUD_ACCOUNT_SCOPES,
  CLOUD_ALLOWED_REGIONS_LIMIT,
  CLOUD_CHECK_OUTCOMES,
  CLOUD_CHECK_TRIGGERS,
  CLOUD_CHECK_WARNINGS_LIMIT,
  CLOUD_CONNECTION_STATUSES,
  CLOUD_PROVIDERS,
  CLOUD_REGION_PATTERN,
} from "./constants";
import { orgs, users } from "./identity";

/** A check's warning (FR-009a and the region edge case). */
export type CloudCheckWarning = {
  module: string | null;
  kind: "missing_permission" | "unchecked" | "region_disabled";
  action?: string;
  region?: string;
  message: string;
};

/** Why a connection's last completion failed. */
export type CloudConnectionError = { code: string; message: string; at: string };

const region = (column: unknown) => sql`${column} is null or ${column} ~ ${sql.raw(`'${CLOUD_REGION_PATTERN}'`)}`;

/** One connection attempt and, once completed, how the platform reaches the account (research R3, R5). */
export const cloudConnections = corePlatform.table(
  "cloud_connections",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    /** Null until completed, or the disconnected account being reconnected. */
    accountId: uuid("account_id"),
    provider: text("provider", { enum: CLOUD_PROVIDERS }).notNull(),
    name: text("name").notNull(),
    /** The provider account number the admin named, if any. */
    expectedExternalId: text("expected_external_id"),
    scope: text("scope", { enum: CLOUD_ACCOUNT_SCOPES }).notNull(),
    /** Intent until completed; copied into cloud_account_apps then. */
    appIds: uuid("app_ids").array().notNull().default(sql`'{}'::uuid[]`),
    defaultRegion: text("default_region"),
    allowedRegions: text("allowed_regions").array().notNull().default(sql`'{}'::text[]`),
    /** The AWS external ID the role must require. Not a secret (research R4). */
    roleExternalId: text("role_external_id").notNull().unique("cloud_connections_role_external_id_unique"),
    templateModules: text("template_modules").array().notNull().default(sql`'{}'::text[]`),
    /** The role ARN, once completed. */
    roleRef: text("role_ref"),
    status: text("status", { enum: CLOUD_CONNECTION_STATUSES }).notNull().default("pending"),
    lastError: jsonb("last_error").$type<CloudConnectionError>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    oneOfCheck("cloud_connections_provider_allowed", t.provider, CLOUD_PROVIDERS),
    oneOfCheck("cloud_connections_scope_allowed", t.scope, CLOUD_ACCOUNT_SCOPES),
    oneOfCheck("cloud_connections_status_allowed", t.status, CLOUD_CONNECTION_STATUSES),
    nameCheck("cloud_connections_name_valid", t.name),
    check(
      "cloud_connections_expected_valid",
      sql`${t.expectedExternalId} is null or char_length(${t.expectedExternalId}) between 1 and 256`,
    ),
    check("cloud_connections_external_id_valid", sql`${t.roleExternalId} ~ '^avrik-[a-z2-7]{26}$'`),
    maxLengthCheck("cloud_connections_role_ref_length", t.roleRef, 2048),
    check("cloud_connections_default_region_valid", region(t.defaultRegion)),
    check(
      "cloud_connections_allowed_regions_valid",
      sql`coalesce(array_length(${t.allowedRegions}, 1), 0) <= ${sql.raw(String(CLOUD_ALLOWED_REGIONS_LIMIT))}`,
    ),
    check(
      "cloud_connections_completed_pair",
      sql`(${t.status} = 'completed') = (${t.completedAt} is not null and ${t.roleRef} is not null and ${t.accountId} is not null)`,
    ),
    foreignKey({
      name: "cloud_connections_account_same_org_fk",
      columns: [t.accountId, t.orgId],
      foreignColumns: [cloudAccounts.id, cloudAccounts.orgId],
    }),
    index("cloud_connections_org_status_idx").on(t.orgId, t.status),
    index("cloud_connections_account_idx").on(t.accountId),
  ],
);

/** The Apps an account with scope 'apps' is available to (research R12). Rows for removed Apps are kept. */
export const cloudAccountApps = corePlatform.table(
  "cloud_account_apps",
  {
    accountId: uuid("account_id").notNull(),
    appId: uuid("app_id").notNull(),
    orgId: uuid("org_id").notNull(),
    createdAt: createdAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    primaryKey({ name: "cloud_account_apps_pk", columns: [t.accountId, t.appId] }),
    foreignKey({
      name: "cloud_account_apps_account_same_org_fk",
      columns: [t.accountId, t.orgId],
      foreignColumns: [cloudAccounts.id, cloudAccounts.orgId],
    }),
    foreignKey({
      name: "cloud_account_apps_app_same_org_fk",
      columns: [t.appId, t.orgId],
      foreignColumns: [apps.id, apps.orgId],
    }),
    index("cloud_account_apps_org_app_idx").on(t.orgId, t.appId),
  ],
);

/** Each test, scheduled check, completion check and refused use (FR-009, FR-010). The newest 50 per account. */
export const cloudAccountChecks = corePlatform.table(
  "cloud_account_checks",
  {
    id: id(),
    orgId: uuid("org_id").notNull(),
    accountId: uuid("account_id").notNull(),
    trigger: text("trigger", { enum: CLOUD_CHECK_TRIGGERS }).notNull(),
    outcome: text("outcome", { enum: CLOUD_CHECK_OUTCOMES }).notNull(),
    reachedAccount: text("reached_account"),
    reason: text("reason"),
    warnings: jsonb("warnings").$type<CloudCheckWarning[]>().notNull().default([]),
    durationMs: integer("duration_ms").notNull(),
    checkedBy: uuid("checked_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    oneOfCheck("cloud_account_checks_trigger_allowed", t.trigger, CLOUD_CHECK_TRIGGERS),
    oneOfCheck("cloud_account_checks_outcome_allowed", t.outcome, CLOUD_CHECK_OUTCOMES),
    maxLengthCheck("cloud_account_checks_reason_length", t.reason, 500),
    check(
      "cloud_account_checks_warnings_array",
      sql`jsonb_typeof(${t.warnings}) = 'array' and jsonb_array_length(${t.warnings}) <= ${sql.raw(String(CLOUD_CHECK_WARNINGS_LIMIT))}`,
    ),
    check("cloud_account_checks_duration_valid", sql`${t.durationMs} >= 0`),
    foreignKey({
      name: "cloud_account_checks_account_same_org_fk",
      columns: [t.accountId, t.orgId],
      foreignColumns: [cloudAccounts.id, cloudAccounts.orgId],
    }),
    index("cloud_account_checks_account_created_idx").on(t.accountId, t.createdAt.desc()),
  ],
);
