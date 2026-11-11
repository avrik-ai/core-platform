/**
 * Allowed values for the platform's text columns. Each is enforced by a check constraint. Adding a value is a minor
 * change; removing one is a major change (constitution Principle V).
 */

export const CORE_PLATFORM_SCHEMA = "core_platform";
export const CORE_PLATFORM_MIGRATIONS_TABLE = "__core_platform_migrations";

export const USER_STATUSES = ["active", "suspended"] as const;
export const ORG_EDITIONS = ["oss", "pro", "enterprise"] as const;
export const ORG_MEMBER_STATUSES = ["invited", "active", "suspended"] as const;
export const CLOUD_PROVIDERS = ["aws", "azure", "gcp"] as const;
export const CLOUD_ACCOUNT_STATUSES = ["pending", "connected", "error", "disconnected"] as const;
/** "org": whole org only; "app": whole org or one App; "app_only": one App only (feature 004, FR-020a). */
export const ROLE_SCOPES = ["org", "app", "app_only"] as const;
export const POLICY_KINDS = ["static", "template"] as const;
export const PERMISSION_SET_KINDS = ["role", "guardrail"] as const;
export const SYSTEM_POLICY_KEYS = ["org-boundary", "app-limit"] as const;
export const PRINCIPAL_TYPES = ["user", "team", "service_account"] as const;
export const SERVICE_ACCOUNT_STATUSES = ["active", "disabled"] as const;
export const AUDIT_KINDS = ["authorization", "admin_change", "authentication"] as const;
export const AUDIT_ACTOR_TYPES = ["user", "service_account", "system"] as const;
export const AUDIT_DECISIONS = ["allow", "deny"] as const;
/** Uploaded pictures (feature 005, research R13). */
export const IMAGE_KINDS = ["avatar", "org_logo"] as const;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
/** Roles one invitation may carry (feature 005, data-model.md). */
export const INVITATION_ROLE_LIMIT = 20;
