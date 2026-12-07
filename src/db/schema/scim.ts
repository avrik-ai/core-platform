/**
 * SCIM provisioning (docs/identity-providers.md): the platform's `scim_tokens`, `scim_request_counts` and
 * `team_scim_links`, and `@better-auth/scim`'s own tables, which only the plugin writes. The tables that say who an
 * identity provider's people and groups are, and which teams they became, are sealed (src/server/trust/registry.ts).
 * Plugin tables keep the plugin's field names as property names, with text ids. In them, `connection_id` is
 * `scim_tokens.id` as text and `provisioning_domain_id` the org id as text.
 */
import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, integer, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

import { newId } from "../ids";
import { corePlatform, createdAt, id, maxLengthCheck, nameCheck, seal, updatedAt } from "./columns";
import { orgs, users } from "./identity";
import { teams } from "./teams";

export const scimTokens = corePlatform.table(
  "scim_tokens",
  {
    /** Also the SCIM connection id, and the `<id>` in `managed_by = 'identity:<id>'`. */
    id: id(),
    /** The connection's provisioning domain: everything it provisions belongs to this org. */
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    name: text("name").notNull(),
    tokenPrefix: text("token_prefix").notNull().unique("scim_tokens_token_prefix_unique"),
    /** The SHA-256 hex of the whole token, compared in constant time. The token is shown once. */
    tokenHash: text("token_hash").notNull().unique("scim_tokens_token_hash_unique"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    nameCheck("scim_tokens_name_valid", t.name),
    maxLengthCheck("scim_tokens_token_prefix_length", t.tokenPrefix, 32, 8),
    check("scim_tokens_hash_not_token", sql`strpos(${t.tokenHash}, ${t.tokenPrefix}) = 0`),
    unique("scim_tokens_id_org_unique").on(t.id, t.orgId),
  ],
);

/**
 * Each token's requests in the current minute, for its limit of 1,200 a minute. One row per token and minute,
 * counted in one statement per request; older minutes are deleted when a new one starts.
 */
export const scimRequestCounts = corePlatform.table(
  "scim_request_counts",
  {
    tokenId: uuid("token_id")
      .notNull()
      .references(() => scimTokens.id, { onDelete: "cascade" }),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull(),
  },
  (t) => [primaryKey({ name: "scim_request_counts_pkey", columns: [t.tokenId, t.windowStart] })],
);

/** Which team a SCIM group became, so a renamed group keeps its team. */
export const teamScimLinks = corePlatform.table(
  "team_scim_links",
  {
    teamId: uuid("team_id").primaryKey(),
    orgId: uuid("org_id").notNull(),
    scimTokenId: uuid("scim_token_id").notNull(),
    /** The plugin's group id. */
    scimGroupId: text("scim_group_id").notNull(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    foreignKey({
      name: "team_scim_links_team_same_org_fk",
      columns: [t.teamId, t.orgId],
      foreignColumns: [teams.id, teams.orgId],
    }).onDelete("cascade"),
    // A team can't be linked to another org's SCIM connection.
    foreignKey({
      name: "team_scim_links_token_same_org_fk",
      columns: [t.scimTokenId, t.orgId],
      foreignColumns: [scimTokens.id, scimTokens.orgId],
    }),
    unique("team_scim_links_group_unique").on(t.scimTokenId, t.scimGroupId),
  ],
);

const pluginId = () => text("id").primaryKey().$defaultFn(newId);
const at = (name: string) => timestamp(name, { withTimezone: true });

export const scimConnectionBindings = corePlatform.table("scim_connection_bindings", {
  id: pluginId(),
  connectionId: text("connection_id").notNull(),
  connectionKey: text("connection_key").notNull().unique("scim_connection_bindings_connection_key_unique"),
  provisioningDomainId: text("provisioning_domain_id").notNull(),
  createdAt: at("created_at").notNull(),
  decommissionedAt: at("decommissioned_at"),
  decommissionStatus: text("decommission_status").notNull().default("active"),
  decommissionCursorUserId: text("decommission_cursor_user_id"),
  decommissionReconciledUserCount: integer("decommission_reconciled_user_count").notNull().default(0),
  decommissionBatchCount: integer("decommission_batch_count").notNull().default(0),
  decommissionRevision: integer("decommission_revision").notNull().default(0),
  decommissionCompletedAt: at("decommission_completed_at"),
  decommissionLeaseId: text("decommission_lease_id"),
  decommissionLeaseExpiresAt: at("decommission_lease_expires_at"),
});

export const scimSubjects = corePlatform.table("scim_subjects", {
  id: pluginId(),
  userId: uuid("user_id")
    .notNull()
    .unique("scim_subjects_user_id_unique")
    .references(() => users.id),
  profileSourceId: text("profile_source_id"),
  revision: integer("revision").notNull(),
  createdAt: at("created_at").notNull(),
  updatedAt: at("updated_at").notNull(),
  /** The record's seal (src/server/trust/seal.ts). */
  seal: seal(),
});

export const scimUsers = corePlatform.table("scim_users", {
  id: pluginId(),
  connectionId: text("connection_id").notNull(),
  provisioningDomainId: text("provisioning_domain_id").notNull(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id),
  connectionUserKey: text("connection_user_key").notNull().unique("scim_users_connection_user_key_unique"),
  userName: text("user_name").notNull(),
  userNameKey: text("user_name_key").notNull().unique("scim_users_user_name_key_unique"),
  primaryEmail: text("primary_email").notNull(),
  workEmailValueIndex: text("work_email_value_index").notNull(),
  emailValueIndex: text("email_value_index").notNull(),
  displayName: text("display_name").notNull(),
  formattedName: text("formatted_name").notNull(),
  givenName: text("given_name"),
  familyName: text("family_name"),
  serializedEmails: text("serialized_emails").notNull(),
  serializedAttributes: text("serialized_attributes"),
  externalId: text("external_id"),
  externalIdKey: text("external_id_key").unique("scim_users_external_id_key_unique"),
  active: boolean("active").notNull(),
  orderKey: text("order_key").notNull().unique("scim_users_order_key_unique"),
  createdAt: at("created_at").notNull(),
  updatedAt: at("updated_at").notNull(),
  /** The record's seal (src/server/trust/seal.ts). */
  seal: seal(),
});

export const scimGroups = corePlatform.table("scim_groups", {
  id: pluginId(),
  connectionId: text("connection_id").notNull(),
  provisioningDomainId: text("provisioning_domain_id").notNull(),
  revision: integer("revision").notNull().default(0),
  displayName: text("display_name").notNull(),
  displayNameKey: text("display_name_key").notNull().unique("scim_groups_display_name_key_unique"),
  externalId: text("external_id"),
  externalIdKey: text("external_id_key").unique("scim_groups_external_id_key_unique"),
  orderKey: text("order_key").notNull().unique("scim_groups_order_key_unique"),
  createdAt: at("created_at").notNull(),
  updatedAt: at("updated_at").notNull(),
  /** The record's seal (src/server/trust/seal.ts). */
  seal: seal(),
});

export const scimGroupMembers = corePlatform.table("scim_group_members", {
  id: pluginId(),
  connectionId: text("connection_id").notNull(),
  groupId: text("group_id")
    .notNull()
    .references(() => scimGroups.id),
  scimUserId: text("scim_user_id")
    .notNull()
    .references(() => scimUsers.id),
  membershipKey: text("membership_key").notNull().unique("scim_group_members_membership_key_unique"),
  createdAt: at("created_at").notNull(),
  /** The record's seal (src/server/trust/seal.ts). */
  seal: seal(),
});

export const scimProjectionGrants = corePlatform.table("scim_projection_grants", {
  id: pluginId(),
  connectionId: text("connection_id").notNull(),
  provisioningDomainId: text("provisioning_domain_id").notNull(),
  scimUserId: text("scim_user_id")
    .notNull()
    .references(() => scimUsers.id),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id),
  sourceKind: text("source_kind").notNull(),
  sourceId: text("source_id").notNull(),
  sourceValue: text("source_value"),
  role: text("role").notNull(),
  grantKey: text("grant_key").notNull().unique("scim_projection_grants_grant_key_unique"),
  createdAt: at("created_at").notNull(),
  updatedAt: at("updated_at").notNull(),
});

export const scimIdentityTombstones = corePlatform.table("scim_identity_tombstones", {
  id: pluginId(),
  connectionId: text("connection_id").notNull(),
  provisioningDomainId: text("provisioning_domain_id").notNull(),
  externalId: text("external_id").notNull(),
  externalIdKey: text("external_id_key").notNull().unique("scim_identity_tombstones_external_id_key_unique"),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id),
  profile: text("profile").notNull(),
  deletedAt: at("deleted_at").notNull(),
  /** The record's seal (src/server/trust/seal.ts). */
  seal: seal(),
});
