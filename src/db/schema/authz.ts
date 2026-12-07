/**
 * Authorization tables (specs/004-authorization/data-model.md): the sets each role includes, per-org version counters
 * for caches, and installation-level backend credentials. Permission sets and their versions live in access.ts, beside
 * roles and the policies generated from them.
 */
import { sql } from "drizzle-orm";
import { bigint, check, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { permissionSets, roles } from "./access";
import { corePlatform, createdAt, id, maxLengthCheck, nameCheck, seal, updatedAt } from "./columns";

export const rolePermissionSets = corePlatform.table(
  "role_permission_sets",
  {
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    permissionSetId: uuid("permission_set_id")
      .notNull()
      .references(() => permissionSets.id),
    /** Equals the role's. NULL for built-in roles. */
    orgId: uuid("org_id"),
    createdAt: createdAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [primaryKey({ name: "role_permission_sets_pk", columns: [t.roleId, t.permissionSetId] })],
);

export const authzVersions = corePlatform.table(
  "authz_versions",
  {
    /** A state key (src/server/trust/registry.ts): "org:<org id>", "builtins", "install", "cred:<2 hex>" or a keyed table's. */
    key: text("key").primaryKey(),
    version: bigint("version", { mode: "number" }).notNull().default(1),
    /** Counts the platform's own changes under this key; only the platform increments it (src/server/trust). */
    seq: bigint("seq", { mode: "number" }).notNull().default(0),
    /** The sum of every sealed row's digest element under this key, as 64 hex digits. */
    digest: text("digest"),
    /** The signed statement over the key, `seq` and `digest`. */
    statement: text("statement"),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "authz_versions_key_valid",
      sql`${t.key} in ('builtins', 'install') or ${t.key} ~ '^org:[0-9a-f-]{36}$' or ${t.key} ~ '^cred:[0-9a-f]{2}$' or ${t.key} ~ '^[a-z][a-z0-9-]{1,30}:[A-Za-z0-9_-]{1,64}$'`,
    ),
    check("authz_versions_version_positive", sql`${t.version} >= 1`),
  ],
);

export const backendCredentials = corePlatform.table(
  "backend_credentials",
  {
    id: id(),
    /** Stored as the audit `source` of the decisions it posts. */
    name: text("name").notNull(),
    /** The non-secret part, used for lookup. */
    keyPrefix: text("key_prefix").notNull().unique("backend_credentials_key_prefix_unique"),
    /** SHA-256 of the key, never the key (research R15). */
    keyHash: text("key_hash").notNull().unique("backend_credentials_key_hash_unique"),
    createdAt: createdAt(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    nameCheck("backend_credentials_name_valid", t.name),
    maxLengthCheck("backend_credentials_key_prefix_length", t.keyPrefix, 32, 8),
    maxLengthCheck("backend_credentials_key_hash_length", t.keyHash, 512, 32),
    check("backend_credentials_hash_not_key", sql`strpos(${t.keyHash}, ${t.keyPrefix}) = 0`),
    uniqueIndex("backend_credentials_name_unique").on(sql`lower(${t.name})`).where(sql`${t.revokedAt} is null`),
  ],
);

export { permissionSets, permissionSetVersions } from "./access";
