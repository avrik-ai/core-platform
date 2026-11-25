/** Feature 008's audit routes (contracts/http.md, "Routes this feature adds"), each with its API description (R8). */
import "server-only";

import { z } from "zod";

import { AUDIT_ACTOR_TYPES, AUDIT_RECORD_KINDS, AUDIT_RETENTION_DAYS } from "../../db/schema/constants";
import type { RouteApi } from "../api/describe";
import { errorResponse } from "../api/errors";
import { limitOf, pageQuery } from "../api/paging";
import { CorePlatformAdminError } from "../auth/admin";
import { authenticateRequest } from "../auth/identity";
import { type Access, createAccess } from "../authz/access";
import { AuditWriteError } from "../authz/audit";
import type { AuthzRoute } from "../authz/internals";
import { originAllowed } from "../authz/routes";
import { acknowledgeTamper } from "../trust/acknowledge";
import { AuditExportTooLargeError, exportAuditRecords } from "./export";
import type { AuditInternals } from "./internals";
import type { AuditFilters } from "./query";
import { getAuditRecord, listAuditRecords, scheduledDeletionAccess } from "./records";
import { getAuditRetention } from "./retention";

type Context = { request: Request; params: Record<string, string>; url: URL; access: Access };

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** Refusals as the one error shape (research R9). */
function auditRefusal(error: unknown): Response {
  if (error instanceof AuditExportTooLargeError) return errorResponse("export_too_large", error.message);
  if (error instanceof AuditWriteError) {
    return errorResponse("unavailable", "The export couldn't be recorded in the audit log, so it was refused.");
  }
  if (!(error instanceof CorePlatformAdminError)) throw error;
  if (error.code === "not-found") return errorResponse("not_found");
  if (error.code === "invalid") {
    return errorResponse("invalid", error.message, {
      problems: error.detail?.problems ?? [error.message],
      ...(error.detail?.fields ? { fields: error.detail.fields } : {}),
    });
  }
  return errorResponse("invalid", error.message);
}

/**
 * A caller reading the current org's audit log. `?org=` names an org whose deletion is scheduled, for its Org Owners
 * (spec edge case "An org scheduled for deletion"); it's not found for anyone else.
 */
export function auditRoute(
  internals: AuditInternals,
  method: string,
  path: string,
  handler: (input: Context) => Promise<Response>,
  api: RouteApi,
): AuthzRoute {
  return {
    method,
    path,
    api,
    handle: async (request, params) => {
      const identity = await authenticateRequest(internals.directory.auth, request);
      if (!identity) {
        return errorResponse("unauthenticated", undefined, {}, { "www-authenticate": 'Bearer realm="core-platform"' });
      }
      if (!originAllowed(internals.authz, request)) return errorResponse("forbidden_origin");
      const url = new URL(request.url);
      const org = url.searchParams.get("org");
      try {
        let access: Access;
        if (org && org !== identity.orgId) {
          access = await scheduledDeletionAccess(internals.authz, identity, org);
        } else {
          if (!identity.orgId) return errorResponse("not_found");
          access = createAccess(internals.authz, identity, {});
        }
        return await handler({ access, request, params, url });
      } catch (error) {
        return auditRefusal(error);
      }
    },
  };
}

const optional = (url: URL, name: string) => url.searchParams.get(name) || undefined;

/** The filters in a request's query string (contracts/http.md). */
function filtersOf(url: URL): AuditFilters {
  const actorType = optional(url, "actorType");
  const actorId = optional(url, "actorId");
  return {
    from: optional(url, "from"),
    to: optional(url, "to"),
    kind: optional(url, "kind") as AuditFilters["kind"],
    actor: actorType ? { type: actorType as "user", id: actorId } : undefined,
    action: optional(url, "action"),
    resourceType: optional(url, "resourceType"),
    resourceId: optional(url, "resourceId"),
    decision: optional(url, "decision") as AuditFilters["decision"],
    appId: optional(url, "app"),
    source: optional(url, "source"),
    module: optional(url, "module"),
  };
}

const orgQuery = z.object({
  org: z.uuid().optional().meta({
    description: "An org whose deletion is scheduled, for its Org Owners. Leave it out for the current org.",
  }),
});

const filterQuery = orgQuery.extend({
  from: z.string().optional().meta({ description: "ISO date and time. Default: 7 days before `to`, or now." }),
  to: z.string().optional().meta({ description: "ISO date and time, exclusive." }),
  kind: z.enum(AUDIT_RECORD_KINDS).optional(),
  actorType: z.enum(AUDIT_ACTOR_TYPES).optional(),
  actorId: z.uuid().optional(),
  action: z.string().max(200).optional(),
  resourceType: z.string().max(200).optional(),
  resourceId: z.string().max(200).optional(),
  decision: z.enum(["allow", "deny"]).optional().meta({
    description: "Also matches list-page records holding an item with this decision.",
  }),
  app: z.uuid().optional().meta({ description: "Records in this App. App-level readers may name only their Apps." }),
  source: z.string().max(100).optional(),
  module: z.string().max(63).optional().meta({
    description: "Feature 011: module events recorded by this module, by its id. Other kinds of record never match.",
  }),
});

const actor = z.object({
  type: z.enum(AUDIT_ACTOR_TYPES),
  id: z.string().nullable(),
  label: z.string().nullable().meta({ description: 'As recorded. "Unknown email" for a sign-in with no account.' }),
});

export const auditRecordSummary = z
  .object({
    id: z.string(),
    at: z.string(),
    kind: z.enum(AUDIT_RECORD_KINDS),
    module: z
      .object({ id: z.string(), label: z.string() })
      .nullable()
      .meta({ description: "The module that recorded a module event; null for every other kind." }),
    actor,
    action: z.string(),
    actionLabel: z.string().nullable(),
    resource: z.object({ type: z.string().nullable(), id: z.string().nullable(), label: z.string().nullable() }),
    app: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
    decision: z.enum(["allow", "deny"]).nullable(),
    source: z.string(),
    itemCount: z.int().nonnegative(),
  })
  .meta({ id: "AuditRecordSummary", description: "One audit record, as the list shows it." });

export const auditRecordDetail = auditRecordSummary
  .extend({
    reasons: z.array(
      z.object({
        role: z.string().nullable(),
        permissionSet: z.string().nullable(),
        rule: z.string().nullable(),
        effect: z.enum(["allow", "deny"]),
      }),
    ),
    items: z.array(
      z.object({
        action: z.string(),
        resourceType: z.string(),
        resourceId: z.string(),
        allowed: z.boolean(),
        rules: z.array(z.string()),
      }),
    ),
    details: z.record(z.string(), z.unknown()),
  })
  .meta({
    id: "AuditRecordDetail",
    description: "Every field of one record: the deciding role, permission set and rule, never policy text.",
  });

export const auditPage = z
  .object({
    items: z.array(auditRecordSummary),
    next: z.string().nullable(),
    scope: z.union([z.literal("org"), z.object({ apps: z.array(z.string()) })]).meta({
      description: '"org" for org-wide readers; otherwise the Apps whose records are shown.',
    }),
  })
  .meta({ id: "AuditPage" });

export const auditRetention = z
  .object({
    days: z
      .literal([...AUDIT_RETENTION_DAYS])
      .nullable()
      .meta({ description: "How long records are kept; null keeps them forever." }),
    nextRunAfter: z.string().nullable(),
  })
  .meta({ id: "AuditRetention" });

export function registerRoutes(internals: AuditInternals) {
  internals.routes.push(
    auditRoute(
      internals,
      "GET",
      "/audit",
      async ({ access, url }) =>
        json(
          await listAuditRecords(access, filtersOf(url), {
            cursor: optional(url, "cursor") ?? null,
            limit: limitOf(url),
          }),
        ),
      {
        summary: "List audit records",
        description:
          "The org's audit records the caller may read, newest first. App-level readers see only their Apps' records.",
        auth: "any",
        query: filterQuery.extend(pageQuery.shape),
        responses: { 200: auditPage },
        errors: ["not_found", "invalid"],
      },
    ),
    auditRoute(
      internals,
      "GET",
      "/audit/export",
      async ({ access, url }) => {
        const result = await exportAuditRecords(access, filtersOf(url));
        return new Response(result.stream, {
          status: 200,
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="${result.filename}"`,
            "cache-control": "no-store",
            "x-record-count": String(result.count),
          },
        });
      },
      {
        summary: "Export audit records as CSV",
        description:
          "The records the list shows for the same filters, at most 1,000,000, with a UTF-8 BOM and UTC times. The export is recorded first.",
        auth: "any",
        query: filterQuery,
        responses: {
          200: { contentType: "text/csv", description: "One row per record. `X-Record-Count` holds the count." },
        },
        errors: ["not_found", "invalid", "export_too_large", "unavailable"],
      },
    ),
    auditRoute(internals, "GET", "/audit/retention", async ({ access }) => json(await getAuditRetention(access)), {
      summary: "Get the org's audit retention",
      auth: "any",
      query: orgQuery,
      responses: { 200: auditRetention },
      errors: ["not_found"],
    }),
    auditRoute(
      internals,
      "POST",
      "/audit/tamper/acknowledge",
      async ({ access }) => json(await acknowledgeTamper(access)),
      {
        summary: "Acknowledge the org's tamper alerts",
        description:
          "Resolves the org's open tamper alerts once every one of its records verifies again (docs/security.md). Needs `platform:org:manage`; refused as `invalid` while any record still fails.",
        auth: "any",
        responses: { 200: z.object({ resolved: z.literal(true) }).meta({ id: "TamperAcknowledged" }) },
        errors: ["not_found", "invalid"],
      },
    ),
    auditRoute(
      internals,
      "GET",
      "/audit/:id",
      async ({ access, params }) => json(await getAuditRecord(access, String(params.id))),
      {
        summary: "Get an audit record",
        auth: "any",
        params: z.object({ id: z.uuid() }),
        query: orgQuery,
        responses: { 200: auditRecordDetail },
        errors: ["not_found"],
      },
    ),
  );
}
