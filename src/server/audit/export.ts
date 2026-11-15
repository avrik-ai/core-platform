/**
 * Exporting the audit log as CSV (feature 008; FR-018, FR-019, SC-005; research R12). The same scope and filters as
 * the list, at most 1,000,000 records, recorded before a byte is sent, and streamed in keyset batches of 1,000 with no
 * connection held between them.
 */
import "server-only";

import { eq } from "drizzle-orm";

import { orgs } from "../../db/schema/identity";
import { CorePlatformAdminError } from "../auth/admin";
import { type Access, accessContext } from "../authz/access";
import type { AuditActor, DecisionReason } from "../authz/audit";
import { actorOfIdentity } from "../directory/common";
import { BOM, csvRow } from "./csv";
import { auditInternalsForAuth } from "./internals";
import {
  type AuditFilters,
  type AuditScope,
  countRows,
  cursorOf,
  type ParsedFilters,
  parseFilters,
  selectRows,
} from "./query";
import { namesFor, type ReadContext, readContextOf, redactSecrets, scopeOf, summaryOf } from "./records";
import { recordAuditEvent } from "./write";

export const EXPORT_BATCH = 1_000;

/** Too many records for one export (FR-018): the route answers `422 export_too_large`. */
export class AuditExportTooLargeError extends CorePlatformAdminError {
  constructor(cap: number) {
    super(
      "invalid",
      `These filters match more than ${cap.toLocaleString("en")} records, too many to export at once. Narrow the date range and export each part.`,
    );
    this.name = "AuditExportTooLargeError";
  }
}

export type AuditExport = { count: number; stream: ReadableStream<Uint8Array>; filename: string };

const COLUMNS = [
  "Time (UTC)",
  "Kind",
  "Actor type",
  "Actor",
  "Action",
  "Resource type",
  "Resource ID",
  "App",
  "Decision",
  "Determining rules",
  "Source",
  "Details",
  // Feature 011, appended so the earlier columns keep their positions.
  "Module",
];

/** The filters as they're recorded with the export: only those given. */
const recordedFilters = (filters: ParsedFilters) =>
  Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined));

const reasonText = (reasons: unknown): string => {
  if (!Array.isArray(reasons)) return "";
  return (reasons as Partial<DecisionReason>[])
    .map((reason) => [reason.role, reason.permissionSet, reason.rule].filter(Boolean).join(" › "))
    .filter(Boolean)
    .join("; ");
};

const dateOf = (date: Date) => date.toISOString().slice(0, 10);

/**
 * The org's records the reader may see as CSV (FR-018). The `platform:audit:exported` record, with the filters and
 * count, is written before the stream is returned; when it can't be, the export is refused with AuditWriteError
 * (FR-019).
 */
export async function exportAuditRecords(access: Access, filters: AuditFilters = {}): Promise<AuditExport> {
  const before = new Date();
  const scope = await scopeOf(access, filters.appId);
  const parsed = parseFilters(filters);
  const internals = auditInternalsForAuth(accessContext(access).internals.auth);
  const cap = internals?.limits.exportRows ?? 1_000_000;
  return exportIn(readContextOf(access), scope, parsed, {
    cap,
    before,
    actor: actorOfIdentity(access.identity),
    source: accessContext(access).source,
  });
}

/** The same for any scope: after authorizing, and from the CLI. */
export async function exportIn(
  context: ReadContext,
  scope: AuditScope,
  filters: ParsedFilters,
  options: { cap: number; before: Date; actor: AuditActor; source: string },
): Promise<AuditExport> {
  const { db } = context;
  const count = await countRows(db, scope, filters, { cap: options.cap, before: options.before });
  if (count > options.cap) throw new AuditExportTooLargeError(options.cap);
  const orgId = scope.kind === "org" ? scope.orgId : null;
  let slug = "installation";
  if (orgId) {
    const [org] = await db.select({ slug: orgs.slug }).from(orgs).where(eq(orgs.id, orgId));
    slug = org?.slug ?? orgId;
  }
  await recordAuditEvent(db, {
    action: "platform:audit:exported",
    orgId,
    appId: filters.appId ?? null,
    actor: options.actor,
    source: options.source,
    resourceType: orgId ? "platform::Org" : null,
    resourceId: orgId,
    details: {
      filters: recordedFilters(filters),
      count,
      ...(scope.kind === "org" && scope.apps ? { apps: scope.apps } : {}),
    },
  });

  const encoder = new TextEncoder();
  const names = { apps: new Map<string, string>(), orgs: new Map<string, string>(), users: new Map<string, string>() };
  let cursor: string | null = null;
  let written = 0;
  let started = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!started) {
        started = true;
        controller.enqueue(encoder.encode(BOM + csvRow(COLUMNS)));
        if (count === 0) controller.close();
        return;
      }
      const limit = Math.min(EXPORT_BATCH, count - written);
      const rows: Awaited<ReturnType<typeof selectRows>> =
        limit > 0 ? await selectRows(db, scope, filters, { cursor, limit, before: options.before }) : [];
      await namesFor(db, rows, names);
      let chunk = "";
      for (const row of rows) {
        const summary = summaryOf(context.definition, names, row);
        const details = row.details as Record<string, unknown>;
        const { reasons, ...rest } = details;
        chunk += csvRow([
          summary.at,
          summary.kind,
          summary.actor.type,
          summary.actor.label ?? summary.actor.id ?? "",
          summary.action,
          summary.resource.type,
          summary.resource.id,
          summary.app ? (summary.app.name ?? summary.app.id) : "",
          summary.decision,
          reasonText(reasons),
          summary.source,
          JSON.stringify(row.kind === "authorization" ? rest : redactSecrets(rest)),
          summary.module?.id ?? "",
        ]);
      }
      written += rows.length;
      const last = rows.at(-1);
      if (last) cursor = cursorOf(last);
      if (chunk) controller.enqueue(encoder.encode(chunk));
      if (rows.length < limit || written >= count || limit === 0) controller.close();
    },
  });
  return { count, stream, filename: `audit-${slug}-${dateOf(options.before)}.csv` };
}
