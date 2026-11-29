/**
 * Audit records for authorization decisions (research R14, FR-032, FR-032a) and authorization admin changes
 * (FR-033). A single check writes one record; a list page or a capability map writes one record holding every item.
 * Records are written before a check returns, and a failed write makes the check deny.
 */
import "server-only";

import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import { markAudit } from "../audit/authentic";

export const BATCH_LIMIT = 200;

export type AuditActor =
  | { type: "user"; id: string; label?: string | undefined }
  | { type: "service_account"; id: string; label?: string | undefined }
  | { type: "system"; label?: string | undefined };

export type DecisionReason = {
  policy: string;
  kind: "rule" | "guardrail" | "system";
  role?: string | undefined;
  permissionSet?: string | undefined;
  rule?: string | undefined;
};

export type DecisionItem = {
  action: string;
  resourceType: string;
  resourceId: string;
  allowed: boolean;
  policies: string[];
  error?: string | undefined;
};

export type DecisionRecord = {
  /** Set by backends, so a resent record is stored once (research R15). */
  id?: string;
  orgId: string;
  appId: string | null;
  actor: AuditActor;
  source: string;
  /** One decision, or a batch in `items`. */
  action: string;
  resourceType: string | null;
  resourceId: string | null;
  allowed: boolean;
  policies: string[];
  reasons?: DecisionReason[];
  items?: DecisionItem[];
  details?: Record<string, unknown>;
  at?: Date;
};

/** For tests: make the next decision record inserts fail, to prove FR-032a. */
export const auditFaults = { failNext: 0 };

export class AuditWriteError extends Error {
  constructor(cause: unknown) {
    super("The authorization decision couldn't be recorded, so it was refused (FR-032a).", { cause });
    this.name = "AuditWriteError";
  }
}

function row(record: DecisionRecord) {
  const items = record.items?.slice(0, BATCH_LIMIT);
  return {
    ...(record.id ? { id: record.id } : {}),
    ...(record.at ? { at: record.at } : {}),
    kind: "authorization" as const,
    orgId: record.orgId,
    appId: record.appId,
    actorType: record.actor.type,
    actorId: record.actor.type === "system" ? null : record.actor.id,
    actorLabel: record.actor.label?.slice(0, 320) ?? null,
    action: record.action.slice(0, 200),
    resourceType: record.resourceType?.slice(0, 200) ?? null,
    resourceId: record.resourceId?.slice(0, 200) ?? null,
    decision: record.allowed ? ("allow" as const) : ("deny" as const),
    determiningPolicies: [...new Set(record.policies)],
    source: record.source.slice(0, 100),
    details: {
      ...(record.details ?? {}),
      ...(record.reasons ? { reasons: record.reasons } : {}),
      ...(items ? { items } : {}),
    },
  };
}

/** Writes decision records. Throws AuditWriteError on any failure; the caller then denies (FR-032a). */
export async function recordDecisions(
  db: CorePlatformDatabase,
  records: DecisionRecord[],
  options: { ignoreDuplicates?: boolean } = {},
) {
  if (records.length === 0) return;
  try {
    if (auditFaults.failNext > 0) {
      auditFaults.failNext--;
      throw new Error("Injected audit failure");
    }
    const insert = db.insert(auditLog).values(await markAudit(db, records.map(row)));
    await (options.ignoreDuplicates ? insert.onConflictDoNothing({ target: auditLog.id }) : insert);
  } catch (error) {
    if (error instanceof AuditWriteError) throw error;
    throw new AuditWriteError(error);
  }
}

export type AdminChange = {
  action: string;
  orgId: string;
  appId?: string | null;
  actor: AuditActor;
  source: "console" | "cli";
  resourceType?: string;
  resourceId?: string;
  before?: unknown;
  after?: unknown;
  details?: Record<string, unknown>;
};

/** An authorization admin change (FR-033), in the caller's transaction when there is one. */
export async function recordAdminChange(db: CorePlatformDatabase, change: AdminChange) {
  await db.insert(auditLog).values(
    await markAudit(db, {
      kind: "admin_change",
      orgId: change.orgId,
      appId: change.appId ?? null,
      actorType: change.actor.type,
      actorId: change.actor.type === "system" ? null : change.actor.id,
      actorLabel: change.actor.label?.slice(0, 320) ?? null,
      action: change.action,
      resourceType: change.resourceType ?? null,
      resourceId: change.resourceId ?? null,
      source: change.source,
      details: {
        ...(change.details ?? {}),
        ...(change.before !== undefined ? { before: change.before } : {}),
        ...(change.after !== undefined ? { after: change.after } : {}),
      },
    }),
  );
}
