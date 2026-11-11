/**
 * Reading the audit log (feature 008, US2; FR-014 to FR-017, FR-014a; research R10). `platform:audit:read` on the
 * Org shows every record of the org; on some Apps, only those Apps' records, limited in SQL. Everyone else, and every
 * record outside the reader's scope, gets not found (constitution Principle II).
 */
import "server-only";

import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { permissionSets, permissionSetVersions, policies } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { auditLog } from "../../db/schema/audit";
import { orgs, users } from "../../db/schema/identity";
import type { RequestIdentity } from "../auth/identity";
import { type Access, accessContext, createAccess } from "../authz/access";
import type { DecisionReason } from "../authz/audit";
import type { AuthzInternals } from "../authz/internals";
import type { PermissionRule } from "../authz/rules";
import type { AuthzDefinition } from "../authz/schema";
import { summarizeRule } from "../authz/summaries";
import { notFound, pageSize } from "../directory/common";
import { holdsOwner } from "../directory/orgs";
import {
  type AuditFilters,
  type AuditKind,
  type AuditRow,
  type AuditScope,
  cursorOf,
  parseFilters,
  READ,
  rowColumns,
  selectRows,
} from "./query";

export type { AuditFilters } from "./query";

export type AuditRecordSummary = {
  id: string;
  at: string;
  kind: AuditKind;
  actor: { type: "user" | "service_account" | "system"; id: string | null; label: string | null };
  action: string;
  actionLabel: string | null;
  resource: { type: string | null; id: string | null; label: string | null };
  app: { id: string; name: string | null } | null;
  decision: "allow" | "deny" | null;
  source: string;
  /** How many decisions a list-page record holds; 0 for any other record. */
  itemCount: number;
};

export type AuditRecordDetail = AuditRecordSummary & {
  reasons: { role: string | null; permissionSet: string | null; rule: string | null; effect: "allow" | "deny" }[];
  items: { action: string; resourceType: string; resourceId: string; allowed: boolean; rules: string[] }[];
  /** Redacted (research R10, FR-017). */
  details: Record<string, unknown>;
};

export type AuditPage = { items: AuditRecordSummary[]; next: string | null; scope: "org" | { apps: string[] } };

/** How a failed sign-in with an address that has no account reads: never the address or its HMAC (FR-017). */
export const UNKNOWN_EMAIL = "Unknown email";
/** A list-page item's rule that was removed after the decision. */
export const REMOVED_RULE = "a rule that has since been removed";

/** What reading needs: the database and the installed modules' declarations, for labels. */
export type ReadContext = { db: CorePlatformDatabase; definition: AuthzDefinition };

export const readContextOf = (access: Access): ReadContext => {
  const { internals } = accessContext(access);
  return { db: internals.db, definition: internals.definition };
};

/**
 * The reader's scope: the whole org with `platform:audit:read` on it, or the Apps where they hold it, each checked in
 * one batch (R2). Not found when there are none, or when `appId` is outside them.
 */
export async function scopeOf(
  access: Access,
  appId?: string | undefined,
): Promise<Extract<AuditScope, { kind: "org" }>> {
  const orgId = access.identity.orgId;
  if (!orgId) throw notFound();
  if (await access.check(READ, { type: "platform::Org" })) return { kind: "org", orgId, apps: null };
  const holding = await access.appsAllowing(READ);
  if (holding !== "all" && holding.length === 0) throw notFound();
  const { db } = readContextOf(access);
  const candidates = await db
    .select({ id: apps.id })
    .from(apps)
    .where(
      and(
        eq(apps.orgId, orgId),
        sql`${apps.removedAt} is null`,
        holding === "all" ? undefined : inArray(apps.id, holding),
      ),
    )
    .orderBy(apps.id);
  const allowed = await access.filter(READ, candidates, (app) => ({ type: "platform::App", id: app.id }));
  if (allowed.length === 0) throw notFound();
  const scope = { kind: "org" as const, orgId, apps: allowed.map((app) => app.id) };
  if (appId !== undefined && !scope.apps.includes(appId)) throw notFound();
  return scope;
}

const SENSITIVE_ANYWHERE = new Set(["secret", "secrets", "password", "passwords", "passwd", "hash", "credential"]);
const SENSITIVE_LAST = new Set(["key", "keys", "token", "tokens", "credentials"]);

/** Whether a field's name says it holds key material: `secret`, `apiKey`, `token_hash`, `emailKey`... */
function sensitiveName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.length === 0) return false;
  return words.some((word) => SENSITIVE_ANYWHERE.has(word)) || SENSITIVE_LAST.has(words.at(-1) as string);
}

/**
 * Drops fields named like secrets, keys, tokens, passwords, hashes or credentials, at any depth (research R10, FR-017).
 * Defense in depth: the writers never store them. Ids such as `keyId` and `tokenId` are kept.
 */
export function redactSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item)) as T;
  if (value === null || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const [name, inner] of Object.entries(value as Record<string, unknown>)) {
    if (sensitiveName(name)) continue;
    result[name] = redactSecrets(inner);
  }
  return result as T;
}

const itemsOf = (row: AuditRow): unknown[] => {
  const items = (row.details as { items?: unknown }).items;
  return Array.isArray(items) ? items : [];
};

const isUnknownEmail = (row: AuditRow) =>
  row.actorType === "system" && typeof (row.details as { emailKey?: unknown }).emailKey === "string";

type Names = { apps: Map<string, string>; orgs: Map<string, string>; users: Map<string, string> };

/** The names a page of records mentions, in three queries at most. */
export async function namesFor(db: CorePlatformDatabase, rows: AuditRow[], known?: Names): Promise<Names> {
  const names: Names = known ?? { apps: new Map(), orgs: new Map(), users: new Map() };
  const appIds = new Set<string>();
  const orgIds = new Set<string>();
  const userIds = new Set<string>();
  const uuid = z.uuid();
  for (const row of rows) {
    if (row.appId && !names.apps.has(row.appId)) appIds.add(row.appId);
    if (row.resourceType === "platform::App" && row.resourceId && uuid.safeParse(row.resourceId).success) {
      if (!names.apps.has(row.resourceId)) appIds.add(row.resourceId);
    }
    if (row.resourceType === "platform::Org" && row.resourceId && uuid.safeParse(row.resourceId).success) {
      if (!names.orgs.has(row.resourceId)) orgIds.add(row.resourceId);
    }
    if (row.actorType === "user" && !row.actorLabel && row.actorId && !names.users.has(row.actorId)) {
      userIds.add(row.actorId);
    }
  }
  if (appIds.size > 0) {
    for (const app of await db
      .select({ id: apps.id, name: apps.name })
      .from(apps)
      .where(inArray(apps.id, [...appIds]))) {
      names.apps.set(app.id, app.name);
    }
  }
  if (orgIds.size > 0) {
    for (const org of await db
      .select({ id: orgs.id, name: orgs.name })
      .from(orgs)
      .where(inArray(orgs.id, [...orgIds]))) {
      names.orgs.set(org.id, org.name);
    }
  }
  if (userIds.size > 0) {
    for (const user of await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(inArray(users.id, [...userIds]))) {
      names.users.set(user.id, user.email);
    }
  }
  return names;
}

/** A record as the list shows it. Names are those recorded; removed people still read as they were (US2 scenario 8). */
export function summaryOf(definition: AuthzDefinition, names: Names, row: AuditRow): AuditRecordSummary {
  const details = row.details as Record<string, unknown>;
  const actorLabel = isUnknownEmail(row)
    ? UNKNOWN_EMAIL
    : (row.actorLabel ?? (row.actorId ? (names.users.get(row.actorId) ?? null) : null));
  let resourceLabel: string | null = null;
  if (row.resourceType === "platform::App" && row.resourceId) resourceLabel = names.apps.get(row.resourceId) ?? null;
  else if (row.resourceType === "platform::Org" && row.resourceId) {
    resourceLabel = names.orgs.get(row.resourceId) ?? null;
  }
  if (!resourceLabel && row.resourceType && typeof details.name === "string") resourceLabel = details.name;
  return {
    id: row.id,
    at: row.at.toISOString(),
    kind: row.kind,
    actor: { type: row.actorType, id: row.actorId, label: actorLabel },
    action: row.action,
    actionLabel: definition.actions.get(row.action)?.label ?? null,
    resource: { type: row.resourceType, id: row.resourceId, label: resourceLabel },
    app: row.appId ? { id: row.appId, name: names.apps.get(row.appId) ?? null } : null,
    decision: row.decision,
    source: row.source,
    itemCount: itemsOf(row).length,
  };
}

/** The org's records the reader may see, newest first, filtered and paged by position (FR-014, FR-015). */
export async function listAuditRecords(
  access: Access,
  filters: AuditFilters = {},
  page: { cursor?: string | null | undefined; limit?: number | undefined } = {},
): Promise<AuditPage> {
  const scope = await scopeOf(access, filters.appId);
  const parsed = parseFilters(filters);
  const context = readContextOf(access);
  return listIn(context, scope, parsed, page);
}

/** The same for any scope: the functions above after authorizing, and the CLI. */
export async function listIn(
  context: ReadContext,
  scope: AuditScope,
  parsed: ReturnType<typeof parseFilters>,
  page: { cursor?: string | null | undefined; limit?: number | undefined },
): Promise<AuditPage> {
  const size = pageSize(page.limit);
  const rows = await selectRows(context.db, scope, parsed, { cursor: page.cursor ?? null, limit: size + 1 });
  const shown = rows.slice(0, size);
  const names = await namesFor(context.db, shown);
  const last = shown.at(-1);
  return {
    items: shown.map((row) => summaryOf(context.definition, names, row)),
    next: rows.length > size && last ? cursorOf(last) : null,
    scope: scope.kind === "org" && scope.apps ? { apps: scope.apps } : "org",
  };
}

const SYSTEM_RULES: Record<string, string> = {
  "org-boundary": "Requests can't reach another org",
  "app-limit": "This key is limited to one App",
};

/** Rule names for policy ids, through the permission set versions that generated them, while they exist (R10). */
export async function ruleNames(context: ReadContext, ids: string[]): Promise<Map<string, string>> {
  const valid = [...new Set(ids)].filter((id) => z.uuid().safeParse(id).success);
  const names = new Map<string, string>();
  if (valid.length === 0) return names;
  const rows = await context.db
    .select({
      id: policies.id,
      systemKey: policies.systemKey,
      ruleIndex: policies.ruleIndex,
      rules: permissionSetVersions.rules,
      setName: permissionSets.name,
    })
    .from(policies)
    .leftJoin(permissionSetVersions, eq(permissionSetVersions.id, policies.permissionSetVersionId))
    .leftJoin(permissionSets, eq(permissionSets.id, permissionSetVersions.permissionSetId))
    .where(inArray(policies.id, valid));
  for (const row of rows) {
    if (row.systemKey) {
      names.set(row.id, SYSTEM_RULES[row.systemKey] ?? row.systemKey);
      continue;
    }
    const index = row.ruleIndex ?? 0;
    const rule = row.rules?.[index];
    let label = `Rule ${index + 1}`;
    try {
      if (rule) label = summarizeRule(context.definition, rule as PermissionRule);
    } catch {
      // A rule of a module that's no longer installed keeps its position as its name.
    }
    names.set(row.id, row.setName ? `${row.setName}: ${label}` : label);
  }
  return names;
}

const policiesOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** Every field of one record the reader may see (FR-016, FR-017). Never policy text. */
export async function getAuditRecord(access: Access, id: string): Promise<AuditRecordDetail> {
  const scope = await scopeOf(access);
  return recordIn(readContextOf(access), scope, id);
}

export async function recordIn(context: ReadContext, scope: AuditScope, id: string): Promise<AuditRecordDetail> {
  if (!z.uuid().safeParse(id).success) throw notFound();
  const [row] = (await context.db
    .select(rowColumns)
    .from(auditLog)
    .where(
      and(
        eq(auditLog.id, id),
        scope.kind === "installation" ? sql`${auditLog.orgId} is null` : eq(auditLog.orgId, scope.orgId),
        scope.kind === "org" && scope.apps ? inArray(auditLog.appId, scope.apps) : undefined,
      ),
    )) as AuditRow[];
  if (!row) throw notFound();
  const summary = summaryOf(context.definition, await namesFor(context.db, [row]), row);
  const { items: _items, reasons: rawReasons, ...rest } = row.details as Record<string, unknown>;
  const items = itemsOf(row) as {
    action?: unknown;
    resourceType?: unknown;
    resourceId?: unknown;
    allowed?: unknown;
    policies?: unknown;
  }[];
  const stored = Array.isArray(rawReasons) ? (rawReasons as Partial<DecisionReason>[]) : null;
  const needed = [...items.flatMap((item) => policiesOf(item.policies)), ...(stored ? [] : row.determiningPolicies)];
  const names = await ruleNames(context, needed);
  const effect: "allow" | "deny" = row.decision === "allow" ? "allow" : "deny";
  const reasons = stored
    ? stored.map((reason) => ({
        role: reason.role ?? null,
        permissionSet: reason.permissionSet ?? null,
        rule: reason.rule ?? null,
        effect,
      }))
    : row.determiningPolicies.map((policy) => ({
        role: null,
        permissionSet: null,
        rule: names.get(policy) ?? REMOVED_RULE,
        effect,
      }));
  return {
    ...summary,
    reasons: row.kind === "authorization" ? reasons : [],
    items: items.map((item) => ({
      action: String(item.action ?? ""),
      resourceType: String(item.resourceType ?? ""),
      resourceId: String(item.resourceId ?? ""),
      allowed: item.allowed === true,
      rules: policiesOf(item.policies).map((policy) => names.get(policy) ?? REMOVED_RULE),
    })),
    details: row.kind === "authorization" ? rest : redactSecrets(rest),
  };
}

/**
 * The Access an Org Owner reads their org's audit log with while its deletion is scheduled (spec edge case "An org
 * scheduled for deletion"). The same rule feature 005 uses for cancelling it: the org's deletion can still be
 * cancelled, and the person holds Org Owner for the whole org. The audit functions then check
 * `platform:audit:read` as usual. Not found otherwise.
 */
export async function scheduledDeletionAccess(
  authz: AuthzInternals,
  identity: RequestIdentity,
  orgId: string,
): Promise<Access> {
  if (identity.principal.type !== "user" || !z.uuid().safeParse(orgId).success) throw notFound();
  const [org] = await authz.db
    .select({ id: orgs.id, restorableUntil: orgs.restorableUntil })
    .from(orgs)
    .where(and(eq(orgs.id, orgId), isNotNull(orgs.removedAt)));
  if (!org?.restorableUntil || org.restorableUntil <= new Date()) throw notFound();
  if (!(await holdsOwner(authz.db, org.id, identity.principal.userId))) throw notFound();
  return createAccess(authz, { ...identity, orgId: org.id, appId: null }, {});
}
