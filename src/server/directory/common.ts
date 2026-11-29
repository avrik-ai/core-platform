/**
 * Helpers shared by feature 005's server functions: refusals, validation with per-field messages, the directory for an
 * Access or identity, and audit records.
 */
import "server-only";

import { eq } from "drizzle-orm";
import type { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { auditLog } from "../../db/schema/audit";
import { orgs } from "../../db/schema/identity";
import { markAudit } from "../audit/authentic";
import { CorePlatformAdminError } from "../auth/admin";
import type { RequestIdentity } from "../auth/identity";
import { type Access, accessContext } from "../authz/access";
import type { AuditActor } from "../authz/audit";
import { type DirectoryInternals, directoryForAuth } from "./internals";

export const notFound = () => new CorePlatformAdminError("not-found", "Not found");
export const stale = () =>
  new CorePlatformAdminError("stale", "This changed since you opened it. Reload, then try again.");
export const taken = (field: string, message: string) => new CorePlatformAdminError("taken", message, { field });
export const limit = (message: string) => new CorePlatformAdminError("limit", message);
export const managed = (message: string) => new CorePlatformAdminError("managed", message);
export const invalidMessage = (message: string) => new CorePlatformAdminError("invalid", message);

/** Refuses an org or App address the console uses itself (feature 007, research R4), as a message on `slug`. */
export function refuseReservedSlug(internals: DirectoryInternals, kind: "org" | "app", slug: string | undefined) {
  if (slug === undefined || !internals.reservedSlugs[kind].has(slug)) return;
  const message = `The address ${slug} is reserved by the console. Choose another.`;
  throw new CorePlatformAdminError("invalid", `slug: ${message}`, {
    problems: [message],
    fields: [{ path: "slug", message }],
  });
}

/**
 * Feature 013: in a single-org installation an App sits where the org's slug would, and addresses that name the org
 * redirect without it, so an App can't take the org's own slug.
 */
export async function refuseOrgSlugAsApp(internals: DirectoryInternals, orgId: string, slug: string | undefined) {
  if (slug === undefined || internals.orgMode !== "single") return;
  const [org] = await internals.db.select({ slug: orgs.slug }).from(orgs).where(eq(orgs.id, orgId)).limit(1);
  if (org?.slug !== slug) return;
  const message = `The address ${slug} is reserved by the console. Choose another.`;
  throw new CorePlatformAdminError("invalid", `slug: ${message}`, {
    problems: [message],
    fields: [{ path: "slug", message }],
  });
}

/** A Zod error as plain-language messages, one per field (FR-019). */
export function fieldsOf(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.map((issue) => ({ path: issue.path.map(String).join("."), message: issue.message }));
}

export function invalidFields(error: z.ZodError): CorePlatformAdminError {
  const fields = fieldsOf(error);
  return new CorePlatformAdminError(
    "invalid",
    fields.map((field) => (field.path ? `${field.path}: ${field.message}` : field.message)).join("; "),
    { problems: fields.map((field) => field.message), fields },
  );
}

export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw invalidFields(result.error);
  return result.data;
}

export function directoryOfAccess(access: Access): DirectoryInternals {
  return directoryForAuth(accessContext(access).internals.auth);
}

export function orgOfAccess(access: Access): string {
  const orgId = access.identity.orgId;
  if (!orgId) throw notFound();
  return orgId;
}

export function userOf(identity: RequestIdentity): { id: string; email: string; name: string } {
  if (identity.principal.type !== "user") throw notFound();
  return { id: identity.principal.userId, email: identity.principal.email, name: identity.principal.name };
}

export function actorOfIdentity(identity: RequestIdentity): AuditActor {
  return identity.principal.type === "user"
    ? { type: "user", id: identity.principal.userId, label: identity.principal.email }
    : { type: "service_account", id: identity.principal.serviceAccountId, label: identity.principal.name };
}

export type DirectoryChange = {
  action: string;
  orgId: string | null;
  appId?: string | null;
  actor: AuditActor;
  source?: "console" | "cli";
  resourceType?: string;
  resourceId?: string;
  details?: Record<string, unknown>;
};

/** An admin change (FR-028), in the caller's transaction. Org-less for a person's own settings. */
export async function recordChange(db: CorePlatformDatabase, change: DirectoryChange) {
  await db.insert(auditLog).values(
    await markAudit(db, {
      kind: "admin_change",
      orgId: change.orgId,
      appId: change.orgId ? (change.appId ?? null) : null,
      actorType: change.actor.type,
      actorId: change.actor.type === "system" ? null : change.actor.id,
      actorLabel: change.actor.label?.slice(0, 320) ?? null,
      action: change.action,
      resourceType: change.resourceType ?? null,
      resourceId: change.resourceId ?? null,
      source: change.source ?? "console",
      details: change.details ?? {},
    }),
  );
}

/** Keyset cursors: base64url JSON of the last row's sort key. */
export function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function decodeCursor<T>(cursor: string | null | undefined): T | null {
  if (!cursor) return null;
  try {
    return JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as T;
  } catch {
    throw invalidMessage("The cursor isn't valid.");
  }
}

export const pageSize = (limit: number | undefined) => Math.min(Math.max(limit ?? 25, 1), 100);
