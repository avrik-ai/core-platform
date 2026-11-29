/**
 * Records the audit module writes itself: exports, retention runs and retention changes. A failure is thrown as
 * feature 004's AuditWriteError, and honors its test fault switch, so an export whose record can't be written is
 * refused (FR-019, FR-032a).
 */
import "server-only";

import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import { type AuditActor, AuditWriteError, auditFaults } from "../authz/audit";
import { markAudit } from "./authentic";

export const SYSTEM_ACTOR: AuditActor = { type: "system", label: "core-platform" };

/** A module event (feature 011), checked by eventProblem before it's written. */
export type ModuleEventRow = {
  id: string;
  at?: Date;
  orgId: string;
  appId: string | null;
  module: string;
  actor: AuditActor;
  action: string;
  resourceType: string | null;
  resourceId: string | null;
  source: string;
  details: Record<string, unknown>;
};

/**
 * Writes module events, failing like feature 004's decision writer. With `ignoreDuplicates`, an id already recorded is
 * skipped, for events a backend resends (FR-009).
 */
export async function recordModuleEvents(
  db: CorePlatformDatabase,
  events: ModuleEventRow[],
  options: { ignoreDuplicates?: boolean } = {},
) {
  if (events.length === 0) return;
  try {
    if (auditFaults.failNext > 0) {
      auditFaults.failNext--;
      throw new Error("Injected audit failure");
    }
    const insert = db.insert(auditLog).values(
      await markAudit(
        db,
        events.map((event) => ({
          id: event.id,
          ...(event.at ? { at: event.at } : {}),
          kind: "module_event" as const,
          module: event.module,
          orgId: event.orgId,
          appId: event.appId,
          actorType: event.actor.type,
          actorId: event.actor.type === "system" ? null : event.actor.id,
          actorLabel: event.actor.label?.slice(0, 320) ?? null,
          action: event.action,
          resourceType: event.resourceType,
          resourceId: event.resourceId,
          source: event.source,
          details: event.details,
        })),
      ),
    );
    await (options.ignoreDuplicates ? insert.onConflictDoNothing({ target: auditLog.id }) : insert);
  } catch (error) {
    throw new AuditWriteError(error);
  }
}

/** An admin change, failing like feature 004's decision writer. */
export async function recordAuditEvent(
  db: CorePlatformDatabase,
  event: {
    action: string;
    orgId: string | null;
    appId?: string | null;
    actor: AuditActor;
    source: string;
    resourceType?: string | null;
    resourceId?: string | null;
    details: Record<string, unknown>;
  },
) {
  try {
    if (auditFaults.failNext > 0) {
      auditFaults.failNext--;
      throw new Error("Injected audit failure");
    }
    await db.insert(auditLog).values(
      await markAudit(db, {
        kind: "admin_change",
        orgId: event.orgId,
        appId: event.orgId ? (event.appId ?? null) : null,
        actorType: event.actor.type,
        actorId: event.actor.type === "system" ? null : event.actor.id,
        actorLabel: event.actor.label?.slice(0, 320) ?? null,
        action: event.action,
        resourceType: event.resourceType ?? null,
        resourceId: event.resourceId ?? null,
        source: event.source,
        details: event.details,
      }),
    );
  } catch (error) {
    throw new AuditWriteError(error);
  }
}
