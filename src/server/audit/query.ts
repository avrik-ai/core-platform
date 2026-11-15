/**
 * The audit log's filters as SQL (feature 008, research R10): the reader's scope, the filters, list-page items and
 * keyset paging on (at desc, id desc). Shared by the list, the export and the CLI.
 */
import "server-only";

import { and, desc, eq, gte, inArray, isNull, lt, type SQL, sql } from "drizzle-orm";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import { AUDIT_ACTOR_TYPES, AUDIT_RECORD_KINDS } from "../../db/schema/constants";
import { decodeCursor, encodeCursor, invalidMessage, parse } from "../directory/common";

export const READ = "platform:audit:read";

/** The default date range: the last 7 days (FR-015). */
export const DEFAULT_DAYS = 7;

/**
 * Whose records a reader sees: an org's, limited to some Apps for App-level readers (FR-014a), or the
 * installation's (the CLI only).
 */
export type AuditScope = { kind: "org"; orgId: string; apps: string[] | null } | { kind: "installation" };

export type AuditKind = (typeof AUDIT_RECORD_KINDS)[number];

export type AuditFilters = {
  /** ISO datetimes; the default is the last 7 days. `to` is exclusive. */
  from?: string | undefined;
  to?: string | undefined;
  kind?: AuditKind | undefined;
  actor?: { type: "user" | "service_account" | "system"; id?: string | undefined } | undefined;
  action?: string | undefined;
  resourceType?: string | undefined;
  resourceId?: string | undefined;
  decision?: "allow" | "deny" | undefined;
  appId?: string | undefined;
  source?: string | undefined;
  /** Feature 011: module events recorded by this module. Other kinds never match. */
  module?: string | undefined;
};

const datetime = z.iso.datetime({ offset: true, message: "Use an ISO date and time, such as 2026-01-31T00:00:00Z." });

export const filtersInput = z
  .object({
    from: datetime.optional(),
    to: datetime.optional(),
    kind: z.enum(AUDIT_RECORD_KINDS).optional(),
    actor: z
      .object({ type: z.enum(AUDIT_ACTOR_TYPES), id: z.uuid("Choose a person or service account.").optional() })
      .optional(),
    action: z.string().trim().min(1).max(200, "Actions have at most 200 characters.").optional(),
    resourceType: z.string().trim().min(1).max(200).optional(),
    resourceId: z.string().trim().min(1).max(200).optional(),
    decision: z.enum(["allow", "deny"]).optional(),
    appId: z.uuid("Choose an App.").optional(),
    source: z.string().trim().min(1).max(100).optional(),
    module: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9-]{0,62}$/, "Choose a module by its id, such as notes.")
      .optional(),
  })
  .refine((value) => !value.from || !value.to || Date.parse(value.to) > Date.parse(value.from), {
    message: "The end must be after the start.",
    path: ["to"],
  });

export type ParsedFilters = z.output<typeof filtersInput>;

export const parseFilters = (filters: AuditFilters | undefined): ParsedFilters => parse(filtersInput, filters ?? {});

/** The date range the filters ask for: the last 7 days before `to` (or now) when there's no start. */
export function rangeOf(filters: ParsedFilters): { from: Date; to: Date | null } {
  const to = filters.to ? new Date(filters.to) : null;
  const from = filters.from
    ? new Date(filters.from)
    : new Date((to ?? new Date()).getTime() - DEFAULT_DAYS * 86_400_000);
  return { from, to };
}

/** A list-page item filter: records whose items hold one matching the resource and decision asked for. */
function itemPattern(filters: ParsedFilters): Record<string, unknown> | null {
  const pattern: Record<string, unknown> = {};
  if (filters.resourceType) pattern.resourceType = filters.resourceType;
  if (filters.resourceId) pattern.resourceId = filters.resourceId;
  if (filters.decision) pattern.allowed = filters.decision === "allow";
  return Object.keys(pattern).length > 0 ? pattern : null;
}

/** The SQL condition for a scope and its filters, records before `before` when given (the export's bound). */
export function whereOf(scope: AuditScope, filters: ParsedFilters, options: { before?: Date } = {}): SQL {
  const { from, to } = rangeOf(filters);
  const top = and(
    filters.resourceType ? eq(auditLog.resourceType, filters.resourceType) : undefined,
    filters.resourceId ? eq(auditLog.resourceId, filters.resourceId) : undefined,
    filters.decision ? eq(auditLog.decision, filters.decision) : undefined,
  );
  const pattern = itemPattern(filters);
  const conditions = [
    scope.kind === "installation" ? isNull(auditLog.orgId) : eq(auditLog.orgId, scope.orgId),
    scope.kind === "org" && scope.apps ? inArray(auditLog.appId, scope.apps) : undefined,
    gte(auditLog.at, from),
    to ? lt(auditLog.at, to) : undefined,
    options.before ? lt(auditLog.at, options.before) : undefined,
    filters.kind ? eq(auditLog.kind, filters.kind) : undefined,
    filters.actor ? eq(auditLog.actorType, filters.actor.type) : undefined,
    filters.actor?.id && filters.actor.type !== "system" ? eq(auditLog.actorId, filters.actor.id) : undefined,
    filters.action ? eq(auditLog.action, filters.action) : undefined,
    filters.appId ? eq(auditLog.appId, filters.appId) : undefined,
    filters.source ? eq(auditLog.source, filters.source) : undefined,
    filters.module ? eq(auditLog.module, filters.module) : undefined,
    // A resource or decision filter also matches list-page records through their items (research R10), using the
    // GIN index on details -> 'items'.
    pattern
      ? sql`((${top}) or (${auditLog.details} ? 'items' and ${auditLog.details} -> 'items' @> ${JSON.stringify([pattern])}::jsonb))`
      : undefined,
  ];
  return and(...conditions) as SQL;
}

/** The record's time at full precision, for cursors: JavaScript dates keep only milliseconds. */
const preciseAt = sql<string>`to_char(${auditLog.at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export type AuditRow = typeof auditLog.$inferSelect & { preciseAt: string };

/** Every column of a record, and its precise time for cursors. */
export const rowColumns = {
  id: auditLog.id,
  at: auditLog.at,
  orgId: auditLog.orgId,
  appId: auditLog.appId,
  kind: auditLog.kind,
  module: auditLog.module,
  actorType: auditLog.actorType,
  actorId: auditLog.actorId,
  actorLabel: auditLog.actorLabel,
  action: auditLog.action,
  resourceType: auditLog.resourceType,
  resourceId: auditLog.resourceId,
  decision: auditLog.decision,
  determiningPolicies: auditLog.determiningPolicies,
  source: auditLog.source,
  details: auditLog.details,
  preciseAt,
};

type Cursor = [string, string];

const isCursor = (value: unknown): value is Cursor =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === "string" &&
  !Number.isNaN(Date.parse(value[0])) &&
  z.uuid().safeParse(value[1]).success;

export function afterCursor(cursor: string | null | undefined): SQL | undefined {
  const value = decodeCursor<unknown>(cursor);
  if (value === null) return undefined;
  if (!isCursor(value)) throw invalidMessage("The cursor isn't valid.");
  return sql`(${auditLog.at}, ${auditLog.id}) < (${value[0]}::timestamptz, ${value[1]}::uuid)`;
}

export const cursorOf = (row: AuditRow) => encodeCursor([row.preciseAt, row.id]);

/** One page of rows, newest first, with one extra to tell whether there's more. */
export async function selectRows(
  db: CorePlatformDatabase,
  scope: AuditScope,
  filters: ParsedFilters,
  options: { cursor?: string | null | undefined; limit: number; before?: Date | undefined },
): Promise<AuditRow[]> {
  return (await db
    .select(rowColumns)
    .from(auditLog)
    .where(
      and(
        whereOf(scope, filters, options.before ? { before: options.before } : {}),
        afterCursor(options.cursor ?? null),
      ),
    )
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(options.limit)) as AuditRow[];
}

/** How many records match, counting at most `cap + 1` (research R12). */
export async function countRows(
  db: CorePlatformDatabase,
  scope: AuditScope,
  filters: ParsedFilters,
  options: { cap: number; before: Date },
): Promise<number> {
  const inner = db
    .select({ one: sql`1` })
    .from(auditLog)
    .where(whereOf(scope, filters, { before: options.before }))
    .limit(options.cap + 1)
    .as("matching");
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(inner);
  return row?.n ?? 0;
}
