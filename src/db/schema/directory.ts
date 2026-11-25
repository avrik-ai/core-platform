/**
 * Orgs, users, teams and Apps (specs/005-orgs-users-teams-apps/data-model.md): invitations and uploaded images. The
 * new columns on orgs, users and org_members live in identity.ts.
 */
import { sql } from "drizzle-orm";
import { check, customType, foreignKey, index, jsonb, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { apps } from "./apps";
import { corePlatform, createdAt, id, maxLengthCheck, oneOfCheck, seal, updatedAt } from "./columns";
import { IMAGE_KINDS, IMAGE_TYPES, INVITATION_ROLE_LIMIT } from "./constants";
import { orgs, users } from "./identity";

/** Postgres bytea, read and written as a Uint8Array. */
const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => "bytea",
  toDriver: (value) => Buffer.from(value),
  fromDriver: (value) => new Uint8Array(value),
});

/** One role an invitation will give: for the whole org (appId null) or one App. */
export type InvitationRole = { roleId: string; appId: string | null };
export type SkippedInvitationRole = InvitationRole & { reason: "not-grantable" | "role-removed" | "app-removed" };

export const invitations = corePlatform.table(
  "invitations",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    email: text("email").notNull(),
    /** lower(trim(email)), for matching. */
    emailKey: text("email_key").notNull(),
    /** NULL only for invitations the operator CLI creates. */
    invitedBy: uuid("invited_by").references(() => users.id),
    /** Set for invitations sent from an App's Members tab. */
    sourceAppId: uuid("source_app_id"),
    roles: jsonb("roles").$type<InvitationRole[]>().notNull().default([]),
    message: text("message"),
    /** SHA-256 (hex) of the link's token. The token itself is never stored. */
    tokenHash: text("token_hash").notNull().unique("invitations_token_hash_unique"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    emailSentAt: timestamp("email_sent_at", { withTimezone: true }),
    emailFailedAt: timestamp("email_failed_at", { withTimezone: true }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedBy: uuid("accepted_by").references(() => users.id),
    skippedRoles: jsonb("skipped_roles").$type<SkippedInvitationRole[]>(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => users.id),
    replacedAt: timestamp("replaced_at", { withTimezone: true }),
    /** When platform:invitation:expired was recorded, the first time the expiry was observed (FR-028). */
    expiryRecordedAt: timestamp("expiry_recorded_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    maxLengthCheck("invitations_email_length", t.email, 320, 3),
    check("invitations_email_has_at", sql`strpos(${t.email}, '@') > 1`),
    check("invitations_email_key_normalized", sql`${t.emailKey} = lower(btrim(${t.email}))`),
    maxLengthCheck("invitations_message_length", t.message, 1000),
    check("invitations_token_hash_hex", sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check(
      "invitations_roles_array",
      sql`jsonb_typeof(${t.roles}) = 'array' and jsonb_array_length(${t.roles}) <= ${sql.raw(String(INVITATION_ROLE_LIMIT))}`,
    ),
    check(
      "invitations_app_roles_only",
      sql`${t.sourceAppId} is null or (jsonb_array_length(${t.roles}) >= 1 and not jsonb_path_exists(${t.roles}, '$[*] ? (@.appId == null)'))`,
    ),
    check("invitations_accepted_pair", sql`(${t.acceptedAt} is null) = (${t.acceptedBy} is null)`),
    check("invitations_revoked_pair", sql`(${t.revokedAt} is null) = (${t.revokedBy} is null)`),
    check("invitations_one_outcome", sql`num_nonnulls(${t.acceptedAt}, ${t.revokedAt}, ${t.replacedAt}) <= 1`),
    check("invitations_expiry_after_creation", sql`${t.expiresAt} > ${t.createdAt}`),
    foreignKey({
      name: "invitations_source_app_same_org_fk",
      columns: [t.sourceAppId, t.orgId],
      foreignColumns: [apps.id, apps.orgId],
    }),
    uniqueIndex("invitations_open_per_address")
      .on(t.orgId, t.emailKey)
      .where(sql`${t.acceptedAt} is null and ${t.revokedAt} is null and ${t.replacedAt} is null`),
    index("invitations_org_created_idx").on(t.orgId, t.createdAt.desc()),
    index("invitations_inviter_created_idx").on(t.invitedBy, t.createdAt.desc()),
  ],
);

export const images = corePlatform.table(
  "images",
  {
    id: id(),
    kind: text("kind", { enum: IMAGE_KINDS }).notNull(),
    userId: uuid("user_id").references(() => users.id),
    orgId: uuid("org_id").references(() => orgs.id),
    contentType: text("content_type", { enum: IMAGE_TYPES }).notNull(),
    bytes: bytea("bytes").notNull(),
    sha256: text("sha256").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    oneOfCheck("images_kind_allowed", t.kind, IMAGE_KINDS),
    oneOfCheck("images_content_type_allowed", t.contentType, IMAGE_TYPES),
    check(
      "images_owner_matches_kind",
      sql`(${t.kind} = 'avatar' and ${t.userId} is not null and ${t.orgId} is null) or (${t.kind} = 'org_logo' and ${t.orgId} is not null and ${t.userId} is null)`,
    ),
    check("images_size", sql`octet_length(${t.bytes}) between 1 and 524288`),
    check("images_sha256_hex", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
  ],
);
