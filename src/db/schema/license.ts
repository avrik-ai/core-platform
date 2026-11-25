/** Licensing (feature 009, specs/009-licensing-paid-modules/data-model.md). */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  jsonb,
  primaryKey,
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
  oneOfCheck,
  seal,
  updatedAt,
} from "./columns";
import { LICENSE_EDITIONS, LICENSE_NOTICE_KINDS } from "./constants";
import { orgMembers, orgs, users } from "./identity";

/** The installation's identity (research R3): exactly one row, created by the migration and never changed. */
export const installation = corePlatform.table(
  "installation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    singleton: boolean("singleton").notNull().default(true),
    createdAt: createdAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    check("installation_singleton_true", sql`${t.singleton}`),
    unique("installation_singleton_unique").on(t.singleton),
  ],
);

/** One row per license key (research R4). A null org is the installation's key. */
export const licenses = corePlatform.table(
  "licenses",
  {
    id: id(),
    orgId: uuid("org_id").references(() => orgs.id),
    /** The compact JWS as added. Never written to the audit log. */
    key: text("key").notNull(),
    licenseId: text("license_id").notNull(),
    customer: text("customer").notNull(),
    edition: text("edition", { enum: LICENSE_EDITIONS }).notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    /** The verified claims, for display. The gate always verifies `key` again. */
    claims: jsonb("claims").$type<Record<string, unknown>>().notNull(),
    addedBy: uuid("added_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    maxLengthCheck("licenses_license_id_length", t.licenseId, 100, 1),
    maxLengthCheck("licenses_customer_length", t.customer, 200, 1),
    oneOfCheck("licenses_edition_allowed", t.edition, LICENSE_EDITIONS),
    jsonTypeCheck("licenses_claims_object", t.claims, "object"),
    uniqueIndex("licenses_org_unique").on(t.orgId).where(sql`${t.orgId} is not null`),
    uniqueIndex("licenses_installation_unique").on(sql`(${t.orgId} is null)`).where(sql`${t.orgId} is null`),
  ],
);

/** One seat per person and paid module in an org (research R8). Released with the membership. */
export const moduleSeats = corePlatform.table(
  "module_seats",
  {
    orgId: uuid("org_id").notNull(),
    moduleId: text("module_id").notNull(),
    userId: uuid("user_id").notNull(),
    assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
    assignedBy: uuid("assigned_by").references(() => users.id),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    primaryKey({ name: "module_seats_pkey", columns: [t.orgId, t.moduleId, t.userId] }),
    moduleIdCheck("module_seats_module_id_valid", t.moduleId),
    foreignKey({
      name: "module_seats_member_fk",
      columns: [t.orgId, t.userId],
      foreignColumns: [orgMembers.orgId, orgMembers.userId],
    }).onDelete("cascade"),
  ],
);

/** A claimed notice, so each email is sent at most once (research R10). */
export const licenseNotices = corePlatform.table(
  "license_notices",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    moduleId: text("module_id").notNull(),
    kind: text("kind", { enum: LICENSE_NOTICE_KINDS }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
    /** Set after a successful send. Null for kinds a run skipped. */
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [
    moduleIdCheck("license_notices_module_id_valid", t.moduleId),
    oneOfCheck("license_notices_kind_allowed", t.kind, LICENSE_NOTICE_KINDS),
    unique("license_notices_claim_unique").on(t.orgId, t.moduleId, t.kind, t.endsAt),
  ],
);
