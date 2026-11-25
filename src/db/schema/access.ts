/** Service accounts, permission sets and their versions (feature 004), policies, roles, role assignments and API keys (data-model.md). */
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

import { apps } from "./apps";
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
  updatedAt,
} from "./columns";
import {
  AUDIT_ACTOR_TYPES,
  PERMISSION_SET_KINDS,
  POLICY_KINDS,
  PRINCIPAL_TYPES,
  ROLE_SCOPES,
  SERVICE_ACCOUNT_STATUSES,
  SYSTEM_POLICY_KEYS,
} from "./constants";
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
    /** The App it belongs to, fixed at creation; NULL means the org (feature 008, research R1). */
    appId: uuid("app_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    removedAt: removedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    nameCheck("service_accounts_name_valid", t.name),
    maxLengthCheck("service_accounts_description_length", t.description, 1000),
    oneOfCheck("service_accounts_status_allowed", t.status, SERVICE_ACCOUNT_STATUSES),
    uniqueIndex("service_accounts_org_name_unique")
      .on(t.orgId, sql`lower(${t.name})`)
      .where(sql`${t.removedAt} is null`),
    unique("service_accounts_id_org_unique").on(t.id, t.orgId),
    foreignKey({
      name: "service_accounts_app_same_org_fk",
      columns: [t.appId, t.orgId],
      foreignColumns: [apps.id, apps.orgId],
    }),
    index("service_accounts_org_app_idx").on(t.orgId, t.appId).where(sql`${t.removedAt} is null`),
  ],
);

export const permissionSets = corePlatform.table(
  "permission_sets",
  {
    id: id(),
    /** NULL means built-in. */
    orgId: uuid("org_id").references(() => orgs.id),
    kind: text("kind", { enum: PERMISSION_SET_KINDS }).notNull(),
    name: text("name").notNull(),
    description: text("description"),
    moduleId: text("module_id"),
    builtinKey: text("builtin_key"),
    /** The highest version. An editor's save is refused unless it opened this version (FR-025). */
    currentVersion: integer("current_version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    removedAt: removedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    oneOfCheck("permission_sets_kind_allowed", t.kind, PERMISSION_SET_KINDS),
    nameCheck("permission_sets_name_valid", t.name, 100),
    maxLengthCheck("permission_sets_description_length", t.description, 1000),
    moduleIdCheck("permission_sets_module_id_valid", t.moduleId),
    maxLengthCheck("permission_sets_builtin_key_length", t.builtinKey, 100, 1),
    check("permission_sets_builtin_key_when_builtin", sql`(${t.builtinKey} is null) = (${t.orgId} is not null)`),
    check("permission_sets_guardrail_in_org", sql`${t.kind} <> 'guardrail' or ${t.orgId} is not null`),
    check("permission_sets_current_version_positive", sql`${t.currentVersion} >= 1`),
    unique("permission_sets_builtin_key_unique").on(t.builtinKey),
    unique("permission_sets_id_org_unique").on(t.id, t.orgId),
    uniqueIndex("permission_sets_org_name_unique")
      .on(t.orgId, sql`lower(${t.name})`)
      .where(sql`${t.orgId} is not null and ${t.removedAt} is null`),
    uniqueIndex("permission_sets_builtin_name_unique").on(sql`lower(${t.name})`).where(sql`${t.orgId} is null`),
  ],
);

export const permissionSetVersions = corePlatform.table(
  "permission_set_versions",
  {
    id: id(),
    permissionSetId: uuid("permission_set_id")
      .notNull()
      .references(() => permissionSets.id),
    /** Equals the set's. NULL for built-ins. */
    orgId: uuid("org_id"),
    version: integer("version").notNull(),
    /** 1 to 200 rules (data-model.md). Validated with Zod before saving. */
    rules: jsonb("rules").$type<unknown[]>().notNull(),
    /** Required exactly for guardrails: { apps: [...] | "all", exemptRoles: [...] }. */
    guardrail: jsonb("guardrail").$type<Record<string, unknown>>(),
    /** The plain-language summary shown when it was saved. */
    summary: text("summary").notNull(),
    /** The earlier version this one copies (FR-026). */
    rolledBackFrom: integer("rolled_back_from"),
    authorType: text("author_type", { enum: AUDIT_ACTOR_TYPES }).notNull(),
    authorId: uuid("author_id"),
    authorLabel: text("author_label"),
    createdAt: createdAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    foreignKey({
      name: "permission_set_versions_set_same_org_fk",
      columns: [t.permissionSetId, t.orgId],
      foreignColumns: [permissionSets.id, permissionSets.orgId],
    }),
    unique("permission_set_versions_set_version_unique").on(t.permissionSetId, t.version),
    check("permission_set_versions_version_positive", sql`${t.version} >= 1`),
    jsonTypeCheck("permission_set_versions_rules_array", t.rules, "array"),
    check("permission_set_versions_rules_count", sql`jsonb_array_length(${t.rules}) between 1 and 200`),
    check(
      "permission_set_versions_guardrail_object",
      sql`${t.guardrail} is null or jsonb_typeof(${t.guardrail}) = 'object'`,
    ),
    maxLengthCheck("permission_set_versions_summary_length", t.summary, 20000),
    check(
      "permission_set_versions_rolled_back_from_earlier",
      sql`${t.rolledBackFrom} is null or (${t.rolledBackFrom} >= 1 and ${t.rolledBackFrom} < ${t.version})`,
    ),
    oneOfCheck("permission_set_versions_author_type_allowed", t.authorType, AUDIT_ACTOR_TYPES),
    check("permission_set_versions_author_id_required", sql`${t.authorType} = 'system' or ${t.authorId} is not null`),
    maxLengthCheck("permission_set_versions_author_label_length", t.authorLabel, 320),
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
    /** The permission set version that generated it (feature 004). NULL only for system policies. */
    permissionSetVersionId: uuid("permission_set_version_id").references(() => permissionSetVersions.id),
    /** The rule's position in that version's rules. */
    ruleIndex: integer("rule_index"),
    /** Set for the two system policies (feature 004, research R12). */
    systemKey: text("system_key", { enum: SYSTEM_POLICY_KEYS }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    oneOfCheck("policies_kind_allowed", t.kind, POLICY_KINDS),
    check("policies_cedar_text_not_empty", sql`char_length(btrim(${t.cedarText})) > 0`),
    maxLengthCheck("policies_description_length", t.description, 1000),
    check("policies_rule_index_valid", sql`${t.ruleIndex} is null or ${t.ruleIndex} >= 0`),
    check("policies_rule_index_with_version", sql`(${t.ruleIndex} is null) = (${t.permissionSetVersionId} is null)`),
    check(
      "policies_system_key_allowed",
      sql`${t.systemKey} is null or ${t.systemKey} in ('org-boundary', 'app-limit')`,
    ),
    check(
      "policies_system_or_version",
      sql`(${t.systemKey} is not null and ${t.orgId} is null and ${t.permissionSetVersionId} is null) or ${t.systemKey} is null`,
    ),
    unique("policies_system_key_unique").on(t.systemKey),
    unique("policies_version_rule_unique").on(t.permissionSetVersionId, t.ruleIndex),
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
    /** Must be a built-in policy or one in the role's org (trigger in the role-assignment-checks migration). Unused since feature 004. */
    templateId: uuid("template_id").references(() => policies.id),
    /** The module that declares a built-in role, "platform" for the platform's (feature 004). */
    moduleId: text("module_id"),
    /** Set for built-in roles created by the built-in sync, such as "insights:editor". */
    builtinKey: text("builtin_key"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    nameCheck("roles_name_valid", t.name, 100),
    moduleIdCheck("roles_module_id_valid", t.moduleId),
    maxLengthCheck("roles_builtin_key_length", t.builtinKey, 100, 1),
    // Only built-in roles have a key. Roles from before feature 004 may be built-in without one.
    check("roles_builtin_key_only_builtin", sql`${t.builtinKey} is null or ${t.orgId} is null`),
    unique("roles_builtin_key_unique").on(t.builtinKey),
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
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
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
    // Per org: built-in roles are shared by every org, so one person can hold Org Owner in several (feature 005).
    unique("role_assignments_unique_per_org")
      .on(t.orgId, t.roleId, t.userId, t.teamId, t.serviceAccountId, t.appId)
      .nullsNotDistinct(),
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
    /**
     * The key that replaced this one when it was rotated (feature 008, research R4). Its foreign key is deferrable and
     * lives in migration 0017, because the old key names the new one before the new one is inserted.
     */
    replacedById: uuid("replaced_by_id"),
    /** When the 7-day expiry warning was sent (FR-011). Until feature 008's code was fixed, when it was claimed. */
    expiryWarnedAt: timestamp("expiry_warned_at", { withTimezone: true }),
    /**
     * When a check claimed the expiry warning, so two checks at once send one. A claim older than 30 minutes with no
     * warning sent is taken again, since its check stopped before sending (code review 2026-11-11, P1 #15).
     */
    expiryWarningClaimedAt: timestamp("expiry_warning_claimed_at", { withTimezone: true }),
    /** Who created the key, for the list (FR-006). NULL for keys made before feature 008. */
    createdByType: text("created_by_type", { enum: AUDIT_ACTOR_TYPES }),
    createdById: uuid("created_by_id"),
    createdByLabel: text("created_by_label"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    nameCheck("api_keys_name_valid", t.name),
    check("api_keys_one_owner", sql`num_nonnulls(${t.serviceAccountId}, ${t.userId}) = 1`),
    check(
      "api_keys_personal_expiry",
      sql`${t.userId} is null or (${t.expiresAt} is not null and ${t.expiresAt} <= ${t.createdAt} + interval '1 year')`,
    ),
    // Service account keys expire within a year (feature 008, FR-004). Keys written by feature 008's code always record
    // who created them; older application versions don't, and stay accepted so the change is additive. Migration 0016
    // also gives every existing key an expiry.
    check(
      "api_keys_service_account_expiry",
      sql`${t.serviceAccountId} is null or ${t.createdByType} is null or (${t.expiresAt} is not null and ${t.expiresAt} <= ${t.createdAt} + interval '1 year')`,
    ),
    check("api_keys_replaced_not_self", sql`${t.replacedById} is distinct from ${t.id}`),
    check(
      "api_keys_created_by_type_allowed",
      sql`${t.createdByType} is null or ${t.createdByType} in ('user', 'service_account', 'system')`,
    ),
    maxLengthCheck("api_keys_created_by_label_length", t.createdByLabel, 320),
    uniqueIndex("api_keys_service_account_name_unique")
      .on(t.serviceAccountId, sql`lower(${t.name})`)
      .where(sql`${t.serviceAccountId} is not null and ${t.revokedAt} is null and ${t.replacedById} is null`),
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
