/** Apps, entitlements and cloud accounts (data-model.md). */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import {
  corePlatform,
  createdAt,
  id,
  jsonTypeCheck,
  maxLengthCheck,
  moduleIdCheck,
  nameCheck,
  oneOfCheck,
  removedAt,
  seal,
  slugCheck,
  updatedAt,
} from "./columns";
import {
  CLOUD_ACCOUNT_SCOPES,
  CLOUD_ACCOUNT_STATUSES,
  CLOUD_ALLOWED_REGIONS_LIMIT,
  CLOUD_PROVIDERS,
  CLOUD_REGION_PATTERN,
} from "./constants";
import { orgs, users } from "./identity";

export const apps = corePlatform.table(
  "apps",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description"),
    /** Ids of the modules enabled in this App. */
    enabledModules: jsonb("enabled_modules").$type<string[]>().notNull().default([]),
    /** Each module's settings, keyed by module id and validated by that module (constitution Principle IV). */
    moduleConfig: jsonb("module_config").$type<Record<string, unknown>>().notNull().default({}),
    /**
     * Feature 009 (research R9): module id → when it was turned on, kept by a trigger. Orders Apps over a lowered App
     * limit.
     */
    modulesEnabledAt: jsonb("modules_enabled_at").$type<Record<string, string>>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    removedAt: removedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    nameCheck("apps_name_valid", t.name),
    slugCheck("apps_slug_valid", t.slug),
    maxLengthCheck("apps_description_length", t.description, 1000),
    jsonTypeCheck("apps_enabled_modules_array", t.enabledModules, "array"),
    jsonTypeCheck("apps_module_config_object", t.moduleConfig, "object"),
    jsonTypeCheck("apps_modules_enabled_at_object", t.modulesEnabledAt, "object"),
    uniqueIndex("apps_org_slug_unique").on(t.orgId, t.slug).where(sql`${t.removedAt} is null`),
    unique("apps_id_org_unique").on(t.id, t.orgId),
  ],
);

export const entitlements = corePlatform.table(
  "entitlements",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    moduleId: text("module_id").notNull(),
    /** Feature 009: `{ seats?, apps? }`, each a positive integer. A missing limit means unlimited. */
    limits: jsonb("limits").$type<Record<string, unknown> & { seats?: number; apps?: number }>().notNull().default({}),
    /** NULL means no expiry. Feature 009: the grant's end date. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** Feature 009 (research R5): null means 14. */
    graceDays: integer("grace_days"),
    /** Feature 009 (research R5): null means 30. */
    readOnlyDays: integer("read_only_days"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    moduleIdCheck("entitlements_module_id_valid", t.moduleId),
    jsonTypeCheck("entitlements_limits_object", t.limits, "object"),
    check("entitlements_grace_days_range", sql`${t.graceDays} is null or ${t.graceDays} between 0 and 365`),
    check("entitlements_read_only_days_range", sql`${t.readOnlyDays} is null or ${t.readOnlyDays} between 0 and 365`),
    // Only seats and apps, each a positive integer when present. CASE keeps the casts from running on non-numbers.
    check(
      "entitlements_limits_shape",
      sql`(${t.limits} - 'seats' - 'apps') = '{}'::jsonb and (case when ${t.limits} -> 'seats' is null then true when jsonb_typeof(${t.limits} -> 'seats') <> 'number' then false else (${t.limits} ->> 'seats')::numeric >= 1 and (${t.limits} ->> 'seats')::numeric = trunc((${t.limits} ->> 'seats')::numeric) end) and (case when ${t.limits} -> 'apps' is null then true when jsonb_typeof(${t.limits} -> 'apps') <> 'number' then false else (${t.limits} ->> 'apps')::numeric >= 1 and (${t.limits} ->> 'apps')::numeric = trunc((${t.limits} ->> 'apps')::numeric) end)`,
    ),
    unique("entitlements_org_module_unique").on(t.orgId, t.moduleId),
  ],
);

export const cloudAccounts = corePlatform.table(
  "cloud_accounts",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    /**
     * Deprecated by feature 006, which writes NULL: `scope` and cloud_account_apps say which Apps an account is
     * available to (research R12). Rows from before 006 were copied into cloud_account_apps.
     */
    appId: uuid("app_id"),
    provider: text("provider", { enum: CLOUD_PROVIDERS }).notNull(),
    /** The AWS account id, Azure subscription id or GCP project id. */
    externalId: text("external_id").notNull(),
    name: text("name").notNull(),
    /** A reference to a secret held elsewhere, never the secret itself (FR-013). */
    credentialRef: text("credential_ref").notNull(),
    status: text("status", { enum: CLOUD_ACCOUNT_STATUSES }).notNull().default("pending"),
    /** "org": every App, now and later; "apps": only the Apps in cloud_account_apps (feature 006, FR-021). */
    scope: text("scope", { enum: CLOUD_ACCOUNT_SCOPES }).notNull().default("org"),
    defaultRegion: text("default_region"),
    /** Empty allows every region (FR-014a). */
    allowedRegions: text("allowed_regions").array().notNull().default(sql`'{}'::text[]`),
    connectedBy: uuid("connected_by").references(() => users.id),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    /** Connected through the simulated provider (FR-025). */
    simulated: boolean("simulated").notNull().default(false),
    statusReason: text("status_reason"),
    failingSince: timestamp("failing_since", { withTimezone: true }),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    /** The latest cloud_account_checks row. Not a foreign key: checks are pruned, and the newest is always kept. */
    lastCheckId: uuid("last_check_id"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    failureEmailedAt: timestamp("failure_emailed_at", { withTimezone: true }),
    recoveryEmailedAt: timestamp("recovery_emailed_at", { withTimezone: true }),
    disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
    disconnectedBy: uuid("disconnected_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    oneOfCheck("cloud_accounts_scope_allowed", t.scope, CLOUD_ACCOUNT_SCOPES),
    check(
      "cloud_accounts_default_region_valid",
      sql`${t.defaultRegion} is null or ${t.defaultRegion} ~ ${sql.raw(`'${CLOUD_REGION_PATTERN}'`)}`,
    ),
    check(
      "cloud_accounts_allowed_regions_valid",
      sql`coalesce(array_length(${t.allowedRegions}, 1), 0) <= ${sql.raw(String(CLOUD_ALLOWED_REGIONS_LIMIT))}`,
    ),
    check(
      "cloud_accounts_default_region_allowed",
      sql`${t.defaultRegion} is null or cardinality(${t.allowedRegions}) = 0 or ${t.defaultRegion} = any(${t.allowedRegions})`,
    ),
    check("cloud_accounts_disconnected_pair", sql`(${t.disconnectedAt} is null) = (${t.disconnectedBy} is null)`),
    maxLengthCheck("cloud_accounts_status_reason_length", t.statusReason, 500),
    unique("cloud_accounts_id_org_unique").on(t.id, t.orgId),
    uniqueIndex("cloud_accounts_org_name_unique")
      .on(t.orgId, sql`lower(${t.name})`)
      .where(sql`${t.status} <> 'disconnected'`),
    index("cloud_accounts_org_status_idx").on(t.orgId, t.status),
    index("cloud_accounts_check_due_idx").on(t.lastCheckedAt).where(sql`${t.status} in ('connected', 'error')`),
    oneOfCheck("cloud_accounts_provider_allowed", t.provider, CLOUD_PROVIDERS),
    oneOfCheck("cloud_accounts_status_allowed", t.status, CLOUD_ACCOUNT_STATUSES),
    maxLengthCheck("cloud_accounts_external_id_length", t.externalId, 256, 1),
    maxLengthCheck("cloud_accounts_credential_ref_length", t.credentialRef, 1000, 1),
    nameCheck("cloud_accounts_name_valid", t.name),
    foreignKey({
      name: "cloud_accounts_app_same_org_fk",
      columns: [t.appId, t.orgId],
      foreignColumns: [apps.id, apps.orgId],
    }),
    // The same provider account can be connected once per org, and by several orgs (clarification of 2026-11-09).
    unique("cloud_accounts_org_provider_external_unique").on(t.orgId, t.provider, t.externalId),
  ],
);
