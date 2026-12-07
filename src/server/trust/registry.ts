/**
 * Every table whose rows grant, shape or restrict access, and how each is sealed. A row's seal covers every column
 * except the ones listed in `excluded`, each with the reason it doesn't decide access. tests/unit/trust/registry.test.ts
 * fails when a column is in neither list, so a new column can't be forgotten, and when the migration's triggers no
 * longer match this file.
 *
 * Each sealed row belongs to a state key, whose signed statement covers every row under it (state.ts):
 *
 * - `org:<org id>`: the org's own rows.
 * - `builtins`: the built-in roles, permission sets, versions and policies, which have no org.
 * - `cred:<2 hex>`: users and their sign-in account links, grouped by the last two hex digits of the user id.
 * - `install`: installation-wide rows.
 * - `<prefix>:<value>`: a `keyed` table's rows that share a value, such as one SCIM group's records. For tables with
 *   many rows per org that are read a few at a time: checking one key reads only its own rows.
 *
 * A key of null means the row is sealed but not counted in any statement: it's checked on its own when it's read.
 */
import "server-only";

import { and, eq, getTableColumns, getTableName, isNull, type SQL, sql } from "drizzle-orm";
import { getTableConfig, type PgColumn, type PgTable } from "drizzle-orm/pg-core";

import {
  apiKeys,
  permissionSets,
  permissionSetVersions,
  policies,
  roleAssignments,
  roles,
  serviceAccounts,
} from "../../db/schema/access";
import { apps, cloudAccounts, entitlements } from "../../db/schema/apps";
import { accounts, jwks, sessions, verifications } from "../../db/schema/auth";
import { authzVersions, backendCredentials, rolePermissionSets } from "../../db/schema/authz";
import { cloudAccountApps, cloudConnections } from "../../db/schema/cloud";
import { invitations } from "../../db/schema/directory";
import { orgMembers, orgs, users } from "../../db/schema/identity";
import { installationSettings } from "../../db/schema/keys";
import { installation, licenses, moduleSeats } from "../../db/schema/license";
import {
  scimGroupMembers,
  scimGroups,
  scimIdentityTombstones,
  scimSubjects,
  scimTokens,
  scimUsers,
  teamScimLinks,
} from "../../db/schema/scim";
import { signInRequirements } from "../../db/schema/sign-in-requirements";
import { orgDomains, ssoProviders } from "../../db/schema/sso";
import { teamMembers, teams } from "../../db/schema/teams";
import { backendIdentities, sealedExtensionTables } from "../../db/schema/trust";

type Row = Record<string, unknown>;

/**
 * Which state key a row belongs to:
 *
 * - `org`: `org:<orgId>`. `org-self`: the org row itself.
 * - `org-or-builtins` / `org-or-install`: `org:<orgId>`, or `builtins` / `install` when the row has no org.
 * - `org-or-cred`: `org:<orgId>`, or the owner's credential group when the row has no org (personal tokens).
 * - `install`: `install`. `cred-user` / `cred-owner`: the credential group of the row's id / its `userId`.
 * - `keyed`: `<prefix>:<value>`, from the definition's `stateKey`. Tables that share a prefix share their keys.
 * - `none`: checked on its own when read, and in no statement.
 */
export type SealScope =
  | "org"
  | "org-self"
  | "org-or-builtins"
  | "org-or-install"
  | "org-or-cred"
  | "install"
  | "cred-user"
  | "cred-owner"
  | "keyed"
  | "none";

/** State key prefixes the platform's own scopes use, which a `keyed` table can't. */
const RESERVED_PREFIXES = new Set(["org", "cred", "builtins", "install"]);

/** A `keyed` table's prefix, and the values its keys take: those the database's check on state keys allows. */
const STATE_KEY_PREFIX = /^[a-z][a-z0-9-]{1,30}$/;

/** Whether a `keyed` table may use a prefix. */
export function keyedPrefixAllowed(prefix: string): boolean {
  return STATE_KEY_PREFIX.test(prefix) && !RESERVED_PREFIXES.has(prefix);
}

export type SealedTableDefinition = {
  table: PgTable;
  /** Columns the seal leaves out, by property name, each with why it doesn't decide access. */
  excluded: Record<string, string>;
  scope: SealScope;
  /**
   * True when a row of this table can take access away, so one that fails its check locks its state key instead of
   * being left out. Left out, a Deny rule or sign-in requirement would grant more than the verified data does.
   */
  restricts: boolean;
  /** The property that holds the row's org, for the scopes that read one. Default `orgId`. */
  orgProperty?: string;
  /**
   * For the `keyed` scope: a row's key is `<prefix>:<value of property>`. The prefix is lowercase letters, digits and
   * hyphens, and none of the platform's own (`org`, `cred`, `builtins`, `install`); the property's values are up to 64
   * letters, digits, hyphens and underscores.
   */
  stateKey?: { prefix: string; property: string };
  /**
   * For a table outside the platform's schema: the fingerprint of its triggers, rules, row policies and defaults as
   * its own migrations make them (`sealedTableFingerprint`). The platform then seals nothing written to the table
   * while they differ, as it does for its own schema: a trigger someone added could otherwise change a record as the
   * platform writes it, and have it sealed. Without it, the table isn't checked.
   */
  schemaFingerprint?: string;
};

export type SealedTable = SealedTableDefinition & {
  name: string;
  /** The Postgres schema the table is in: core_platform, or an extension's own. */
  schema: string;
  /** Property names of the primary key, in order. */
  primaryKey: string[];
  /** Property names the seal covers, in column order. */
  sealed: string[];
  /** Property name → column, for every column. */
  columns: Record<string, PgColumn>;
  /** Column name → property name. */
  byColumnName: Record<string, string>;
};

const UPDATED = "changes on every update and decides nothing";
const LAST_USED = "records use for display; decides nothing";

/** The two hex digits that group a user's identity records. */
export const credentialGroup = (userId: string) => `cred:${userId.slice(-2).toLowerCase()}`;

const DEFINITIONS: SealedTableDefinition[] = [
  // Authorization
  {
    table: roles,
    excluded: { updatedAt: UPDATED, description: "shown to admins only" },
    scope: "org-or-builtins",
    restricts: false,
  },
  {
    table: permissionSets,
    excluded: { updatedAt: UPDATED, description: "shown to admins only" },
    scope: "org-or-builtins",
    restricts: true,
  },
  { table: permissionSetVersions, excluded: {}, scope: "org-or-builtins", restricts: true },
  { table: rolePermissionSets, excluded: {}, scope: "org-or-builtins", restricts: false },
  {
    table: policies,
    excluded: { updatedAt: UPDATED, description: "shown to admins only" },
    scope: "org-or-builtins",
    restricts: true,
  },
  { table: roleAssignments, excluded: {}, scope: "org", restricts: false },
  {
    table: serviceAccounts,
    excluded: { updatedAt: UPDATED, description: "shown to admins only" },
    scope: "org",
    restricts: false,
  },
  {
    table: apiKeys,
    excluded: {
      updatedAt: UPDATED,
      lastUsedAt: LAST_USED,
      expiryWarnedAt: "records that an expiry email was sent",
      expiryWarningClaimedAt: "lets one process send the expiry email",
    },
    scope: "org-or-cred",
    restricts: false,
  },
  // The directory
  {
    table: orgs,
    excluded: { updatedAt: UPDATED, logoImageId: "a picture; decides nothing" },
    scope: "org-self",
    restricts: true,
  },
  {
    table: orgMembers,
    excluded: { updatedAt: UPDATED, lastUsedAt: LAST_USED, lastAppId: "where the person lands; checked when used" },
    scope: "org",
    restricts: false,
  },
  {
    table: teams,
    excluded: { updatedAt: UPDATED, description: "shown to admins only" },
    scope: "org",
    restricts: false,
  },
  { table: teamMembers, excluded: {}, scope: "org", restricts: false },
  {
    table: apps,
    excluded: { updatedAt: UPDATED, description: "shown to people only" },
    scope: "org",
    restricts: false,
  },
  {
    table: invitations,
    excluded: {
      updatedAt: UPDATED,
      emailSentAt: "records delivery",
      emailFailedAt: "records delivery",
      expiryRecordedAt: "records that the expiry was audited",
    },
    scope: "org",
    restricts: false,
  },
  { table: signInRequirements, excluded: {}, scope: "org", restricts: true },
  // Licensing
  { table: entitlements, excluded: { updatedAt: UPDATED }, scope: "org-or-install", restricts: false },
  { table: licenses, excluded: { updatedAt: UPDATED }, scope: "org-or-install", restricts: false },
  { table: moduleSeats, excluded: {}, scope: "org", restricts: false },
  { table: installation, excluded: {}, scope: "install", restricts: true },
  { table: installationSettings, excluded: { updatedAt: UPDATED }, scope: "install", restricts: true },
  // Cloud accounts
  {
    table: cloudAccounts,
    excluded: {
      updatedAt: UPDATED,
      statusReason: "explains a health check",
      failingSince: "records a health check",
      lastCheckedAt: "records a health check",
      lastCheckId: "records a health check",
      lastUsedAt: LAST_USED,
      failureEmailedAt: "records delivery",
      recoveryEmailedAt: "records delivery",
    },
    scope: "org",
    restricts: false,
  },
  { table: cloudAccountApps, excluded: {}, scope: "org", restricts: false },
  {
    table: cloudConnections,
    excluded: { updatedAt: UPDATED, lastError: "explains a failed attempt" },
    scope: "org",
    restricts: false,
  },
  // Identity
  { table: users, excluded: { updatedAt: UPDATED }, scope: "cred-user", restricts: false },
  { table: accounts, excluded: { updatedAt: UPDATED }, scope: "cred-owner", restricts: false },
  // A used or expired verification can only be put back by someone who also has the link that was emailed.
  { table: verifications, excluded: { updatedAt: UPDATED }, scope: "none", restricts: false },
  { table: jwks, excluded: {}, scope: "install", restricts: false },
  // A session works only with its cookie, signed with the auth secret; the seal stops its row naming someone else.
  {
    table: sessions,
    excluded: {
      updatedAt: UPDATED,
      ipAddress: "shown to the person; decides nothing",
      userAgent: "shown to the person; decides nothing",
    },
    scope: "none",
    restricts: false,
  },
  { table: backendCredentials, excluded: { lastUsedAt: LAST_USED }, scope: "install", restricts: false },
  {
    table: backendIdentities,
    excluded: { lastBatchAt: "when the last batch arrived" },
    scope: "install",
    restricts: false,
  },
  // Identity providers: which domains an org owns, the connections people sign in through, and SCIM tokens.
  { table: orgDomains, excluded: { updatedAt: UPDATED }, scope: "org", restricts: false },
  {
    table: ssoProviders,
    excluded: { updatedAt: UPDATED },
    scope: "org",
    restricts: false,
    orgProperty: "organizationId",
  },
  { table: scimTokens, excluded: { updatedAt: UPDATED, lastUsedAt: LAST_USED }, scope: "org", restricts: false },
  // Which tables outside the platform's own are under seal: one that fails could hide that a table is.
  { table: sealedExtensionTables, excluded: {}, scope: "install", restricts: true },
];

/** A table definition with its columns, primary key and sealed fields worked out. */
export function describeTable(definition: SealedTableDefinition): SealedTable {
  const columns = getTableColumns(definition.table) as Record<string, PgColumn>;
  const config = getTableConfig(definition.table);
  const byColumnName: Record<string, string> = {};
  for (const [property, column] of Object.entries(columns)) byColumnName[column.name] = property;
  const primaryKey = config.primaryKeys.length
    ? (config.primaryKeys[0]?.columns ?? []).map((column) => byColumnName[column.name] as string)
    : Object.entries(columns)
        .filter(([, column]) => column.primary)
        .map(([property]) => property);
  const sealed = Object.keys(columns).filter((property) => property !== "seal" && !(property in definition.excluded));
  const name = getTableName(definition.table);
  if (definition.scope === "keyed") {
    const { prefix, property } = definition.stateKey ?? { prefix: "", property: "" };
    if (!keyedPrefixAllowed(prefix) || !(property in columns)) {
      throw new Error(`core-platform: ${name} is keyed, so it needs a stateKey with a prefix of its own and a column`);
    }
  } else if (definition.stateKey) {
    throw new Error(`core-platform: ${name} has a stateKey, which only the keyed scope uses`);
  }
  return {
    ...definition,
    name,
    schema: config.schema ?? "public",
    primaryKey,
    sealed,
    columns,
    byColumnName,
  };
}

/**
 * The platform's tables that came under seal after installations were already protected: SCIM's copy of each identity
 * provider's directory, which decides who the provider's people and groups are. They join the seal as an extension's
 * tables do (extension-tables.ts): on a protected installation, once, with the records they hold then.
 *
 * Each SCIM user is under a key of its own, and each SCIM group's records, with the team it became, under the group's:
 * syncing one person or group checks only theirs, and a record put back from before shows even though its seal fits.
 * The plugin's other tables, its role grants and its record of each connection, decide nothing the console reads
 * (UNSEALED_TABLES).
 */
/**
 * The SCIM plugin's counter of writes to a record, which it bumps to notice concurrent ones. Every group write bumps
 * each member's, so sealing it would make each one re-sign the statements of every member's credential group.
 */
const REVISION = "a counter the SCIM plugin bumps to notice concurrent writes; changing it only makes a write retry";

const LATER_DEFINITIONS: SealedTableDefinition[] = [
  {
    table: scimUsers,
    excluded: { updatedAt: UPDATED },
    scope: "keyed",
    stateKey: { prefix: "scim-user", property: "id" },
    restricts: false,
  },
  {
    table: scimGroups,
    excluded: { updatedAt: UPDATED, revision: REVISION },
    scope: "keyed",
    stateKey: { prefix: "scim-group", property: "id" },
    restricts: false,
  },
  {
    table: scimGroupMembers,
    excluded: {},
    scope: "keyed",
    stateKey: { prefix: "scim-group", property: "groupId" },
    restricts: false,
  },
  {
    table: teamScimLinks,
    excluded: {},
    scope: "keyed",
    stateKey: { prefix: "scim-group", property: "scimGroupId" },
    restricts: false,
  },
  // Which connection may change a person's profile, and who a deleted SCIM user was: under their person's key.
  { table: scimSubjects, excluded: { updatedAt: UPDATED, revision: REVISION }, scope: "cred-owner", restricts: false },
  { table: scimIdentityTombstones, excluded: {}, scope: "cred-owner", restricts: false },
];

export const SEALED_TABLES: SealedTable[] = DEFINITIONS.map(describeTable);
const BY_NAME = new Map(SEALED_TABLES.map((table) => [table.name, table]));
const BY_TABLE = new Map(SEALED_TABLES.map((table) => [table.table, table]));
const PLATFORM = new Set(SEALED_TABLES.map((table) => table.name));
/** Tables registered from an installation's own record of them, not by code (extension-tables.ts). */
const FROM_RECORD = new Set<string>();
/** The platform's tables that joined the seal later (LATER_DEFINITIONS), in the platform's own schema. */
const LATER = new Set<string>();
for (const table of LATER_DEFINITIONS.map(describeTable)) {
  SEALED_TABLES.push(table);
  BY_NAME.set(table.name, table);
  BY_TABLE.set(table.table, table);
  LATER.add(table.name);
}

/** Whether a table is one of the platform's own that joined the seal later. */
export function joinedLater(name: string): boolean {
  return LATER.has(name);
}

/**
 * The sealed tables this process's code declared that join the seal on their own, after protection: extensions' tables
 * and the platform's later ones.
 */
export function declaredExtensionTables(): SealedTable[] {
  return SEALED_TABLES.filter((table) => !PLATFORM.has(table.name) && !FROM_RECORD.has(table.name));
}

/**
 * Adds an extension's own tables (docs/extensions.md, `sealedTables`): sealed and verified like the platform's, under
 * the state keys their scope names. Called once, when the console is built. A table registered twice keeps its first
 * description; one whose name the platform already uses is refused.
 */
export function registerSealedTables(definitions: readonly SealedTableDefinition[]): void {
  for (const definition of definitions) {
    if (BY_TABLE.has(definition.table)) continue;
    const table = describeTable(definition);
    if (table.schema === "core_platform") {
      throw new Error(`core-platform: ${table.name} is in the platform's own schema, so an extension can't seal it`);
    }
    // Code's description replaces one read from the installation's record.
    if (FROM_RECORD.has(table.name)) forget(table.name);
    if (BY_NAME.has(table.name)) throw new Error(`core-platform: a sealed table named ${table.name} already exists`);
    SEALED_TABLES.push(table);
    BY_NAME.set(table.name, table);
    BY_TABLE.set(table.table, table);
  }
}

function forget(name: string) {
  const existing = BY_NAME.get(name);
  if (!existing) return;
  SEALED_TABLES.splice(SEALED_TABLES.indexOf(existing), 1);
  BY_NAME.delete(name);
  BY_TABLE.delete(existing.table);
  FROM_RECORD.delete(name);
}

/**
 * Adds a table this process's code didn't declare, as the installation recorded it, so a command that loads no
 * extension still counts and checks its records. Skipped when a table of that name is already known.
 */
export function registerRecordedTable(table: SealedTable): void {
  if (BY_NAME.has(table.name)) return;
  SEALED_TABLES.push(table);
  BY_NAME.set(table.name, table);
  BY_TABLE.set(table.table, table);
  FROM_RECORD.add(table.name);
}

export function sealedTableNamed(name: string): SealedTable | undefined {
  return BY_NAME.get(name);
}

export function sealedTableFor(table: unknown): SealedTable | undefined {
  return BY_TABLE.get(table as PgTable);
}

/** The state key a row belongs to, or null for a row checked on its own. */
export function stateKeyOf(table: SealedTable, row: Row): string | null {
  const org = row[table.orgProperty ?? "orgId"] as string | null | undefined;
  switch (table.scope) {
    case "org":
      return org ? `org:${org}` : null;
    case "org-self":
      return `org:${row.id as string}`;
    case "org-or-builtins":
      return org ? `org:${org}` : "builtins";
    case "org-or-install":
      return org ? `org:${org}` : "install";
    case "org-or-cred":
      return org ? `org:${org}` : credentialGroup(row.userId as string);
    case "install":
      return "install";
    case "cred-user":
      return credentialGroup(row.id as string);
    case "cred-owner":
      return credentialGroup(row.userId as string);
    case "keyed": {
      const { prefix, property } = table.stateKey as { prefix: string; property: string };
      const value = row[property];
      return value === null || value === undefined ? null : `${prefix}:${String(value)}`;
    }
    case "none":
      return null;
  }
}

/** The condition that selects a table's rows under a state key, or null when none of its rows can be under it. */
export function keyCondition(table: SealedTable, key: string): SQL | null {
  const column = (property: string) => table.columns[property] as PgColumn;
  const [kind, value] = key.includes(":")
    ? [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)]
    : [key, ""];
  const orgProperty = table.orgProperty ?? "orgId";
  const groupOf = (property: string) => sql`right(${column(property)}::text, 2) = ${value}`;
  switch (table.scope) {
    case "org":
      return kind === "org" ? eq(column(orgProperty), value) : null;
    case "org-self":
      return kind === "org" ? eq(column("id"), value) : null;
    case "org-or-builtins":
      return kind === "org" ? eq(column(orgProperty), value) : kind === "builtins" ? isNull(column(orgProperty)) : null;
    case "org-or-install":
      return kind === "org" ? eq(column(orgProperty), value) : kind === "install" ? isNull(column(orgProperty)) : null;
    case "org-or-cred":
      return kind === "org"
        ? eq(column(orgProperty), value)
        : kind === "cred"
          ? (and(isNull(column(orgProperty)), groupOf("userId")) ?? null)
          : null;
    case "install":
      return kind === "install" ? sql`true` : null;
    case "cred-user":
      return kind === "cred" ? groupOf("id") : null;
    case "cred-owner":
      return kind === "cred" ? groupOf("userId") : null;
    case "keyed": {
      const { prefix, property } = table.stateKey as { prefix: string; property: string };
      return kind === prefix ? eq(column(property), value) : null;
    }
    case "none":
      return null;
  }
}

/** Converts a `to_jsonb` row (column names) into property names. */
export function rowFromColumns(table: SealedTable, json: Record<string, unknown>): Row {
  const row: Row = {};
  for (const [name, value] of Object.entries(json)) {
    const property = table.byColumnName[name];
    if (property) row[property] = value;
  }
  return row;
}

/** The primary key's values, in order. */
export function primaryKeyOf(table: SealedTable, row: Row): unknown[] {
  return table.primaryKey.map((property) => row[property]);
}

/** Tables that aren't sealed, so the registry test can tell a forgotten table from a deliberate one. */
export const UNSEALED_TABLES: Record<string, string> = {
  audit_log: "protected by its own chain (audit/segments.ts)",
  audit_segments: "the audit log's chain, itself keyed (audit/segments.ts)",
  authz_versions: "holds the signed statements themselves",
  rate_limits: "counters; resetting one only lifts a limit",
  sign_in_failures: "counters; resetting one only lifts a limit",
  api_key_rate: "counters; resetting one only lifts a limit",
  api_key_refusals: "counters for display",
  license_notices: "records that an email was sent",
  images: "pictures; decide nothing",
  module_registry: "records what modules declared; the declarations come from code",
  cloud_account_checks: "the history of health checks",
  published_bundles: "signed with the publishing key, which backends check (trust/publish.ts)",
  published_keys: "signed with the publishing key, which backends check (trust/publish.ts)",
  published_manifest: "signed with the publishing key, which backends check (trust/publish.ts)",
  audit_inbox: "each batch signed by its backend, and checked when collected (trust/inbox.ts)",
  inbox_streams: "the inbox's progress; resetting it lets a batch already collected in again, whose records count once",
  scim_request_counts: "counters; resetting one only lifts a limit",
  scim_connection_bindings:
    "whether the SCIM plugin still serves a connection; the sealed SCIM token decides who can call it",
  scim_projection_grants: "the SCIM plugin's own role grants, which the console doesn't use: it maps no roles",
};

export { authzVersions };

/**
 * The sealed tables the database has, as tables with a `seal` column: one a later migration adds, or gives its seal
 * column, is missing until it runs, and counts as having no records. A table removed while it held records, or its
 * seal column, still changes its state keys' digests.
 */
export async function presentTables(db: {
  execute: (query: ReturnType<typeof sql>) => Promise<{ rows: unknown[] }>;
}): Promise<Set<string>> {
  const { rows } = await db.execute(
    sql`select n.nspname || '.' || c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'information_schema')
           and exists (select 1 from pg_attribute a
                        where a.attrelid = c.oid and a.attname = 'seal' and a.attnum > 0 and not a.attisdropped)`,
  );
  return new Set((rows as { name: string }[]).map((row) => row.name));
}

export const tableName = (table: SealedTable) => `${table.schema}.${table.name}`;
