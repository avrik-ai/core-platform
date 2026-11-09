/** Apps, entitlements and cloud accounts (data-model.md). */
import { sql } from "drizzle-orm";
import { foreignKey, jsonb, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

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
  slugCheck,
  updatedAt,
} from "./columns";
import { CLOUD_ACCOUNT_STATUSES, CLOUD_PROVIDERS } from "./constants";
import { orgs } from "./identity";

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
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    removedAt: removedAt(),
  },
  (t) => [
    nameCheck("apps_name_valid", t.name),
    slugCheck("apps_slug_valid", t.slug),
    maxLengthCheck("apps_description_length", t.description, 1000),
    jsonTypeCheck("apps_enabled_modules_array", t.enabledModules, "array"),
    jsonTypeCheck("apps_module_config_object", t.moduleConfig, "object"),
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
    limits: jsonb("limits").$type<Record<string, unknown>>().notNull().default({}),
    /** NULL means no expiry. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    moduleIdCheck("entitlements_module_id_valid", t.moduleId),
    jsonTypeCheck("entitlements_limits_object", t.limits, "object"),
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
    /** NULL means the account is shared across the org. */
    appId: uuid("app_id"),
    provider: text("provider", { enum: CLOUD_PROVIDERS }).notNull(),
    /** The AWS account id, Azure subscription id or GCP project id. */
    externalId: text("external_id").notNull(),
    name: text("name").notNull(),
    /** A reference to a secret held elsewhere, never the secret itself (FR-013). */
    credentialRef: text("credential_ref").notNull(),
    status: text("status", { enum: CLOUD_ACCOUNT_STATUSES }).notNull().default("pending"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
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
