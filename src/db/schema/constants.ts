/**
 * Allowed values for the platform's text columns. Each is enforced by a check constraint. Adding a value is a minor
 * change; removing one is a major change (constitution Principle V).
 */

export const CORE_PLATFORM_SCHEMA = "core_platform";
export const CORE_PLATFORM_MIGRATIONS_TABLE = "__core_platform_migrations";

export const USER_STATUSES = ["active", "suspended"] as const;
export const ORG_EDITIONS = ["oss", "pro", "enterprise"] as const;
export const MODULE_REGISTRY_KINDS = ["module", "extension"] as const;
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
/** The platform's own record kinds. Unchanged since feature 003; AUDIT_RECORD_KINDS adds module events. */
export const AUDIT_KINDS = ["authorization", "admin_change", "authentication"] as const;
/** Every kind of audit record: the platform's, and modules' own events (feature 011). */
export const AUDIT_RECORD_KINDS = [...AUDIT_KINDS, "module_event"] as const;
export const AUDIT_ACTOR_TYPES = ["user", "service_account", "system"] as const;
export const AUDIT_DECISIONS = ["allow", "deny"] as const;
/** Uploaded pictures (feature 005, research R13). */
export const IMAGE_KINDS = ["avatar", "org_logo"] as const;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
/** Roles one invitation may carry (feature 005, data-model.md). */
export const INVITATION_ROLE_LIMIT = 20;
/** Cloud accounts (feature 006, data-model.md). */
export const CLOUD_ACCOUNT_SCOPES = ["org", "apps"] as const;
export const CLOUD_CONNECTION_STATUSES = ["pending", "completed", "cancelled"] as const;
export const CLOUD_CHECK_TRIGGERS = ["connect", "test", "scheduled", "use"] as const;
export const CLOUD_CHECK_OUTCOMES = ["ok", "ok_with_warnings", "refused", "unreachable", "wrong_account"] as const;
/** A provider region name, such as eu-west-1 or us-gov-west-1. */
export const CLOUD_REGION_PATTERN = "^[a-z]{2}(-[a-z]+)+-[0-9]$";
export const CLOUD_ALLOWED_REGIONS_LIMIT = 30;
export const CLOUD_PENDING_LIMIT = 50;
export const CLOUD_ACCOUNT_LIMIT = 500;
export const CLOUD_TEST_RATE = 10;
export const CLOUD_CHECK_HISTORY = 50;
/** Service accounts, keys and the audit log (feature 008, data-model.md). */
export const AUDIT_RETENTION_DAYS = [365, 730, 1095, 2555] as const;
export const SERVICE_ACCOUNT_KEY_DAYS = [30, 90, 180, 365] as const;
/** How long a rotated key keeps working, in seconds (research R4). */
export const KEY_OVERLAPS = { none: 0, "1h": 3600, "1d": 86400, "7d": 604800 } as const;
export const KEY_RATE_PER_MINUTE = 600;
export const MAX_KEYS_PER_SERVICE_ACCOUNT = 10;
export const MAX_SERVICE_ACCOUNTS_PER_ORG = 500;
export const MAX_AUDIT_EXPORT_ROWS = 1_000_000;
/** Keys expiring within this many days are "expiring" and get the warning email (FR-011). */
export const KEY_EXPIRY_WARNING_DAYS = 7;
export const CLOUD_CHECK_WARNINGS_LIMIT = 200;
/** Licensing (feature 009, data-model.md). */
export const LICENSE_EDITIONS = ["pro", "enterprise"] as const;
export const LICENSE_NOTICE_KINDS = [
  "expiring-30",
  "expiring-7",
  "expiring-1",
  "grace",
  "read-only",
  "locked",
] as const;
