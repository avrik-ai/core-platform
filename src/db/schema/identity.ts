/** Users, orgs and org memberships (data-model.md). */
import { sql } from "drizzle-orm";
import { boolean, check, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import {
  corePlatform,
  createdAt,
  id,
  maxLengthCheck,
  nameCheck,
  oneOfCheck,
  removedAt,
  slugCheck,
  updatedAt,
} from "./columns";
import { ORG_EDITIONS, ORG_MEMBER_STATUSES, USER_STATUSES } from "./constants";

export const users = corePlatform.table(
  "users",
  {
    id: id(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    status: text("status", { enum: USER_STATUSES }).notNull().default("active"),
    /** Better Auth's `emailVerified` (feature 003). */
    emailVerified: boolean("email_verified").notNull().default(false),
    /** Better Auth's `image`: a profile picture URL from an identity provider (feature 003). */
    image: text("image"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    removedAt: removedAt(),
  },
  (t) => [
    maxLengthCheck("users_email_length", t.email, 320, 3),
    maxLengthCheck("users_image_length", t.image, 2000),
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
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    removedAt: removedAt(),
  },
  (t) => [
    nameCheck("orgs_name_valid", t.name),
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
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    oneOfCheck("org_members_status_allowed", t.status, ORG_MEMBER_STATUSES),
    // Also the target of the composite foreign keys from team_members and role_assignments.
    unique("org_members_org_user_unique").on(t.orgId, t.userId),
  ],
);
