/** Service accounts, policies, roles, role assignments and API keys (data-model.md). */
import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { apps } from "./apps";
import { corePlatform, createdAt, id, maxLengthCheck, nameCheck, oneOfCheck, removedAt, updatedAt } from "./columns";
import { POLICY_KINDS, PRINCIPAL_TYPES, ROLE_SCOPES, SERVICE_ACCOUNT_STATUSES } from "./constants";
import { orgMembers, orgs } from "./identity";
import { teams } from "./teams";

export const serviceAccounts = corePlatform.table(
  "service_accounts",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    name: text("name").notNull(),
    description: text("description"),
    status: text("status", { enum: SERVICE_ACCOUNT_STATUSES }).notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    removedAt: removedAt(),
  },
  (t) => [
    nameCheck("service_accounts_name_valid", t.name),
    maxLengthCheck("service_accounts_description_length", t.description, 1000),
    oneOfCheck("service_accounts_status_allowed", t.status, SERVICE_ACCOUNT_STATUSES),
    uniqueIndex("service_accounts_org_name_unique")
      .on(t.orgId, sql`lower(${t.name})`)
      .where(sql`${t.removedAt} is null`),
    unique("service_accounts_id_org_unique").on(t.id, t.orgId),
  ],
);

export const policies = corePlatform.table(
  "policies",
  {
    id: id(),
    /** NULL means built-in. */
    orgId: uuid("org_id").references(() => orgs.id),
    kind: text("kind", { enum: POLICY_KINDS }).notNull(),
    cedarText: text("cedar_text").notNull(),
    description: text("description"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    oneOfCheck("policies_kind_allowed", t.kind, POLICY_KINDS),
    check("policies_cedar_text_not_empty", sql`char_length(btrim(${t.cedarText})) > 0`),
    maxLengthCheck("policies_description_length", t.description, 1000),
  ],
);

export const roles = corePlatform.table(
  "roles",
  {
    id: id(),
    /** NULL means built-in. */
    orgId: uuid("org_id").references(() => orgs.id),
    name: text("name").notNull(),
    description: text("description"),
    scope: text("scope", { enum: ROLE_SCOPES }).notNull(),
    /** Must be a built-in policy or one in the role's org (trigger in the role-assignment-checks migration). */
    templateId: uuid("template_id").references(() => policies.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    nameCheck("roles_name_valid", t.name, 100),
    maxLengthCheck("roles_description_length", t.description, 1000),
    oneOfCheck("roles_scope_allowed", t.scope, ROLE_SCOPES),
    uniqueIndex("roles_builtin_name_unique").on(sql`lower(${t.name})`).where(sql`${t.orgId} is null`),
    uniqueIndex("roles_org_name_unique").on(t.orgId, sql`lower(${t.name})`).where(sql`${t.orgId} is not null`),
  ],
);

export const roleAssignments = corePlatform.table(
  "role_assignments",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id),
    principalType: text("principal_type", { enum: PRINCIPAL_TYPES }).notNull(),
    userId: uuid("user_id"),
    teamId: uuid("team_id"),
    serviceAccountId: uuid("service_account_id"),
    /** NULL means the whole org. */
    appId: uuid("app_id"),
    createdAt: createdAt(),
  },
  (t) => [
    oneOfCheck("role_assignments_principal_type_allowed", t.principalType, PRINCIPAL_TYPES),
    check(
      "role_assignments_one_principal",
      sql`num_nonnulls(${t.userId}, ${t.teamId}, ${t.serviceAccountId}) = 1 and (
        (${t.principalType} = 'user' and ${t.userId} is not null) or
        (${t.principalType} = 'team' and ${t.teamId} is not null) or
        (${t.principalType} = 'service_account' and ${t.serviceAccountId} is not null))`,
    ),
    // Leaves with the org membership (FR-010).
    foreignKey({
      name: "role_assignments_org_member_fk",
      columns: [t.orgId, t.userId],
      foreignColumns: [orgMembers.orgId, orgMembers.userId],
    }).onDelete("cascade"),
    foreignKey({
      name: "role_assignments_team_same_org_fk",
      columns: [t.teamId, t.orgId],
      foreignColumns: [teams.id, teams.orgId],
    }),
    foreignKey({
      name: "role_assignments_service_account_same_org_fk",
      columns: [t.serviceAccountId, t.orgId],
      foreignColumns: [serviceAccounts.id, serviceAccounts.orgId],
    }),
    foreignKey({
      name: "role_assignments_app_same_org_fk",
      columns: [t.appId, t.orgId],
      foreignColumns: [apps.id, apps.orgId],
    }),
    unique("role_assignments_unique").on(t.roleId, t.userId, t.teamId, t.serviceAccountId, t.appId).nullsNotDistinct(),
  ],
);

export const apiKeys = corePlatform.table(
  "api_keys",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    /** Set for a service account key. */
    serviceAccountId: uuid("service_account_id"),
    /** Set for a personal token (feature 003, FR-022a). */
    userId: uuid("user_id"),
    appId: uuid("app_id"),
    name: text("name").notNull(),
    /** The non-secret part shown in lists and used for lookup. */
    keyPrefix: text("key_prefix").notNull().unique("api_keys_key_prefix_unique"),
    /** Only a hash is stored (FR-012). Feature 008 chooses the algorithm. */
    keyHash: text("key_hash").notNull().unique("api_keys_key_hash_unique"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** A personal token created from an SSO session (FR-022c). */
    createdWithSso: boolean("created_with_sso").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    nameCheck("api_keys_name_valid", t.name),
    check("api_keys_one_owner", sql`num_nonnulls(${t.serviceAccountId}, ${t.userId}) = 1`),
    check(
      "api_keys_personal_expiry",
      sql`${t.userId} is null or (${t.expiresAt} is not null and ${t.expiresAt} <= ${t.createdAt} + interval '1 year')`,
    ),
    maxLengthCheck("api_keys_key_prefix_length", t.keyPrefix, 32, 8),
    maxLengthCheck("api_keys_key_hash_length", t.keyHash, 512, 32),
    check("api_keys_hash_not_key", sql`strpos(${t.keyHash}, ${t.keyPrefix}) = 0`),
    foreignKey({
      name: "api_keys_service_account_same_org_fk",
      columns: [t.serviceAccountId, t.orgId],
      foreignColumns: [serviceAccounts.id, serviceAccounts.orgId],
    }),
    // A personal token belongs to an org member, and leaves with the membership (FR-022b).
    foreignKey({
      name: "api_keys_org_member_fk",
      columns: [t.orgId, t.userId],
      foreignColumns: [orgMembers.orgId, orgMembers.userId],
    }).onDelete("cascade"),
    foreignKey({
      name: "api_keys_app_same_org_fk",
      columns: [t.appId, t.orgId],
      foreignColumns: [apps.id, apps.orgId],
    }),
  ],
);
