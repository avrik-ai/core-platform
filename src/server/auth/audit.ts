/**
 * Audit records for authentication events (FR-029, research R19, data-model.md "Audit events"). Account events are
 * kind "authentication"; configuration and credential changes are "admin_change".
 */
import "server-only";

import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import { markAudit } from "../audit/authentic";
import { createHmac } from "node:crypto";

export type AuthAuditActor =
  | { type: "user"; id: string; label?: string | undefined }
  | { type: "service_account"; id: string; label?: string | undefined }
  | { type: "system"; label?: string | undefined };

export type AuthAuditEvent = {
  action: string;
  kind: "authentication" | "admin_change";
  /** Omit for an installation-level record. */
  orgId?: string | null | undefined;
  appId?: string | null | undefined;
  actor: AuthAuditActor;
  resourceType?: string | undefined;
  resourceId?: string | undefined;
  details?: Record<string, unknown> | undefined;
  /** "auth" for the handlers, "cli" for the operator CLI, or the id of the extension that recorded it. */
  source?: string | undefined;
};

/** An HMAC of a lowercased email, so records and the sign-in limiter can match an address without storing it. */
export function emailKey(secret: string, email: string): string {
  return createHmac("sha256", secret).update(email.trim().toLowerCase()).digest("hex");
}

export async function recordAuthEvent(db: CorePlatformDatabase, event: AuthAuditEvent): Promise<void> {
  await db.insert(auditLog).values(
    await markAudit(db, {
      kind: event.kind,
      orgId: event.orgId ?? null,
      appId: event.appId ?? null,
      actorType: event.actor.type,
      actorId: event.actor.type === "system" ? null : event.actor.id,
      actorLabel: event.actor.label?.slice(0, 320) ?? null,
      action: event.action,
      resourceType: event.resourceType ?? null,
      resourceId: event.resourceId ?? null,
      source: event.source ?? "auth",
      details: event.details ?? {},
    }),
  );
}
