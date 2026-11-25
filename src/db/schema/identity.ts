/** Users, orgs and org memberships (data-model.md). */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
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
  nameCheck,
  oneOfCheck,
  removedAt,
  seal,
  slugCheck,
  updatedAt,
} from "./columns";
import {
  AUDIT_RETENTION_DAYS,
  CLOUD_REGION_PATTERN,
  ORG_EDITIONS,
  ORG_MEMBER_STATUSES,
  USER_STATUSES,
} from "./constants";

export const users = corePlatform.table(
  "users",
  {
    id: id(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    status: text("status", { enum: USER_STATUSES }).notNull().default("active"),
    /** IANA time zone and BCP 47 language tag, from Settings › Profile (feature 005). */
    timezone: text("timezone"),
    locale: text("locale"),
    /** Theme, density and default org and App, kept across devices (feature 005, data-model.md). */
    preferences: jsonb("preferences").$type<Record<string, unknown>>().notNull().default({}),
    /** Better Auth's `emailVerified` (feature 003). */
    emailVerified: boolean("email_verified").notNull().default(false),
    /** Better Auth's `image`: a profile picture URL from an identity provider (feature 003). */
    image: text("image"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    removedAt: removedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    maxLengthCheck("users_email_length", t.email, 320, 3),
    maxLengthCheck("users_image_length", t.image, 2000),
    maxLengthCheck("users_timezone_length", t.timezone, 64),
    maxLengthCheck("users_locale_length", t.locale, 35),
    jsonTypeCheck("users_preferences_object", t.preferences, "object"),
    // Full address validation belongs to the authentication feature. Storage rejects values that can't be addresses.
    check("users_email_has_at", sql`strpos(${t.email}, '@') > 1`),
    oneOfCheck("users_status_allowed", t.status, USER_STATUSES),
    nameCheck("users_name_valid", t.name),
    uniqueIndex("users_email_unique").on(sql`lower(${t.email})`).where(sql`${t.removedAt} is null`),
  ],
);

export const orgs = corePlatform.table(
  "orgs",
  {
    id: id(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    edition: text("edition", { enum: ORG_EDITIONS }).notNull().default("oss"),
    /** An images row of kind org_logo for this org (trigger check_org_logo, feature 005). */
    logoImageId: uuid("logo_image_id"),
    timezone: text("timezone"),
    locale: text("locale"),
    /** Who created the org from the console, for the daily limit (feature 005, FR-022a). */
    createdBy: uuid("created_by").references((): AnyPgColumn => users.id),
    /** Who scheduled the deletion, and until when an Org Owner can cancel it (feature 005, research R8). */
    removedBy: uuid("removed_by").references((): AnyPgColumn => users.id),
    restorableUntil: timestamp("restorable_until", { withTimezone: true }),
    /** Connection setup for new cloud accounts (feature 006, FR-022). */
    cloudDefaultRegion: text("cloud_default_region"),
    /** The modules new templates include; NULL means the modules the org is entitled to (FR-023). */
    cloudTemplateModules: text("cloud_template_modules").array(),
    /** The org's accent color, "#rrggbb", applied when the console's brand allows org customization (feature 007). */
    accentColor: text("accent_color"),
    /** How long the org's audit records are kept, in days; NULL means forever (feature 008, FR-022). */
    auditRetentionDays: integer("audit_retention_days"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    removedAt: removedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    nameCheck("orgs_name_valid", t.name),
    maxLengthCheck("orgs_timezone_length", t.timezone, 64),
    maxLengthCheck("orgs_locale_length", t.locale, 35),
    check(
      "orgs_cloud_default_region_valid",
      sql`${t.cloudDefaultRegion} is null or ${t.cloudDefaultRegion} ~ ${sql.raw(`'${CLOUD_REGION_PATTERN}'`)}`,
    ),
    check("orgs_restorable_only_removed", sql`${t.restorableUntil} is null or ${t.removedAt} is not null`),
    check("orgs_accent_color_valid", sql`${t.accentColor} is null or ${t.accentColor} ~ '^#[0-9a-f]{6}$'`),
    check(
      "orgs_audit_retention_days_allowed",
      sql`${t.auditRetentionDays} is null or ${t.auditRetentionDays} in (${sql.raw(AUDIT_RETENTION_DAYS.join(", "))})`,
    ),
    index("orgs_restorable_slug_idx").on(t.slug).where(sql`${t.restorableUntil} is not null`),
    slugCheck("orgs_slug_valid", t.slug),
    oneOfCheck("orgs_edition_allowed", t.edition, ORG_EDITIONS),
    uniqueIndex("orgs_slug_unique").on(t.slug).where(sql`${t.removedAt} is null`),
  ],
);

export const orgMembers = corePlatform.table(
  "org_members",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    status: text("status", { enum: ORG_MEMBER_STATUSES }).notNull().default("active"),
    /** The last sign-in through one of the org's SSO providers. Personal tokens in SSO-required orgs read it (FR-022c). */
    lastSsoAt: timestamp("last_sso_at", { withTimezone: true }),
    /** When the person last made this their current org, so they land in it at their next sign-in (FR-011). */
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    /** The App last opened in this org, for landing after sign-in (feature 005, FR-024). Checked when used. */
    lastAppId: uuid("last_app_id"),
    /**
     * The provisioning connection that manages this membership, "<extension>:<connection id>", or null (feature 012,
     * research R6). The console refuses membership changes for managed members; role assignments still work.
     */
    managedBy: text("managed_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    oneOfCheck("org_members_status_allowed", t.status, ORG_MEMBER_STATUSES),
    check("org_members_managed_by_valid", sql`${t.managedBy} ~ '^[a-z0-9-]{1,63}:[A-Za-z0-9_-]{1,100}$'`),
    // Also the target of the composite foreign keys from team_members and role_assignments.
    unique("org_members_org_user_unique").on(t.orgId, t.userId),
  ],
);
