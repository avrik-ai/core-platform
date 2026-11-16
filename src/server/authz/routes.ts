/**
 * The /api/core-platform/v1/authz routes (contracts/http.md). Each one authenticates with feature 003, is authorized
 * with Cedar inside the server function it calls, and answers a denial with the same 404 as a missing record
 * (constitution Principle II). Refusals come after the authorization check, so they never reveal records the caller
 * can't see.
 */
import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { serviceAccounts } from "../../db/schema/access";
import { apps } from "../../db/schema/apps";
import { orgMembers, orgs, users } from "../../db/schema/identity";
import { teams } from "../../db/schema/teams";
import type { RouteApi } from "../api/describe";
import { type ErrorCode, errorResponse } from "../api/errors";
import { limitOf, pageOf, wholeList } from "../api/paging";
import { type ModuleEventRow, recordModuleEvents } from "../audit/write";
import { CorePlatformAdminError } from "../auth/admin";
import { authenticateRequest, unauthenticated } from "../auth/identity";
import { internalsOf } from "../auth/internals";
import { type Access, createAccess, notFoundResponse } from "./access";
import { actorFor, assignRole, listAssignments, type PrincipalRef, requireAllowed, unassignRole } from "./admin";
import {
  appNames,
  copyRole,
  createRole,
  getPermissionSet,
  getRole,
  listPermissionSets,
  listRoles,
  type PermissionSetDraft,
  previewPermissionSet,
  removePermissionSet,
  removeRole,
  rollbackPermissionSet,
  savePermissionSet,
  updateRole,
} from "./admin-sets";
import {
  assignBody,
  assignmentPage,
  assignmentSchema,
  assignmentsQuery,
  bundleSchema,
  capabilitiesSchema,
  createRoleBody,
  decisionRecordSchema,
  decisionsBody,
  definitionSchema,
  directorySchema,
  effectivePermissionsSchema,
  effectiveQuery,
  eventRecordSchema,
  eventsBody,
  explanationSchema,
  idParams,
  permissionSetDetailSchema,
  permissionSetDraftSchema,
  permissionSetPreviewSchema,
  permissionSetSummarySchema,
  roleSummarySchema,
  rollbackBody,
  savePermissionSetBody,
  simulateBody,
  updateRoleBody,
} from "./api-schemas";
import { BATCH_LIMIT, type DecisionRecord, recordDecisions } from "./audit";
import { verifyBackendCredential } from "./backend-credentials";
import type { ResourceRef } from "./declarations";
import { eventProblem } from "./events";
import { effectivePermissions, simulate } from "./explain";
import type { AuthzInternals, AuthzRoute } from "./internals";
import { orgChanged } from "./org-changed";
import type { AuthzDefinition } from "./schema";
import { bundleActions, bundleEvents, bundleResourceTypes, loadBundle, readVersions } from "./snapshot";
import { createHash } from "node:crypto";

type Handler = (input: {
  access: Access;
  request: Request;
  params: Record<string, string>;
  url: URL;
}) => Promise<Response>;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** Maps a refused admin action to its ErrorBody (contracts/http.md, "Common rules"; feature 008, research R9). */
export function refusal(error: unknown): Response {
  if (!(error instanceof CorePlatformAdminError)) throw error;
  const detail = error.detail ?? {};
  switch (error.code) {
    case "not-found":
      return notFoundResponse();
    case "invalid":
      return errorResponse("invalid", error.message, {
        problems: detail.problems ?? [error.message],
        ...(detail.fields ? { fields: detail.fields } : {}),
        ...(detail.field ? { field: detail.field } : {}),
        // Feature 009: why a license key was refused.
        ...(detail.reason ? { reason: detail.reason } : {}),
      });
    case "taken":
      return errorResponse("taken", error.message, detail.field ? { field: detail.field } : {});
    case "escalation":
      return errorResponse("escalation", error.message, { missing: detail.missing ?? [] });
    case "stale":
    case "limit":
    case "managed":
    case "provider-not-configured":
    case "sso-required":
    case "lockout":
      return errorResponse(error.code.replaceAll("-", "_") as ErrorCode, error.message);
    // Feature 009's refusals, within feature 008's codes so the API stays additive: `code` says which.
    case "seat-limit":
    case "app-limit":
      return errorResponse("limit", error.message, { code: error.code });
    case "keys-disabled":
    case "module-read-only":
      return errorResponse("managed", error.message, { code: error.code });
    default:
      return errorResponse("invalid", error.message, { problems: [error.message] });
  }
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // Fall through.
  }
  throw new CorePlatformAdminError("invalid", "The request body must be a JSON object.");
}

/** Requests with a session cookie that change something must come from a trusted origin, as Better Auth's do. */
export function originAllowed(internals: AuthzInternals, request: Request): boolean {
  if (request.method === "GET" || request.method === "HEAD") return true;
  if (request.headers.get("authorization")) return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const { environment } = internalsOf(internals.auth);
  const allowed = [
    new URL(environment.baseURL).origin,
    ...environment.trustedOrigins.map((value) => new URL(value).origin),
  ];
  return allowed.includes(origin);
}

export { ORG_HEADER, orgChanged } from "./org-changed";

/** A route that needs a signed-in caller with a current org. */
export function route(
  internals: AuthzInternals,
  method: string,
  path: string,
  handler: Handler,
  api?: RouteApi,
): AuthzRoute {
  return {
    method,
    path,
    api,
    handle: async (request, params) => {
      const identity = await authenticateRequest(internals.auth, request);
      if (!identity) return unauthenticated();
      if (!originAllowed(internals, request)) return errorResponse("forbidden_origin");
      const changed = orgChanged(identity, request);
      if (changed) return changed;
      if (!identity.orgId) return notFoundResponse();
      const url = new URL(request.url);
      const access = createAccess(internals, identity, {});
      try {
        return await handler({ access, request, params, url });
      } catch (error) {
        return refusal(error);
      }
    },
  };
}

/** The combined definition, with labels only: never policies (contracts/http.md). */
const fingerprints = new WeakMap<AuthzDefinition, string>();

/**
 * A short hash of what a bundle takes from the console's declarations (feature 011, research R7), so a console
 * deployed with new actions, resource types or events gives backends a new ETag, and they stop being answered 304.
 */
export function definitionFingerprint(definition: AuthzDefinition): string {
  let fingerprint = fingerprints.get(definition);
  if (!fingerprint) {
    const text = JSON.stringify([bundleActions(definition), bundleResourceTypes(definition), bundleEvents(definition)]);
    fingerprint = createHash("sha256").update(text).digest("hex").slice(0, 12);
    fingerprints.set(definition, fingerprint);
  }
  return fingerprint;
}

export function definitionView(internals: AuthzInternals) {
  const { definition } = internals;
  return {
    modules: [...definition.modules.values()].map((module) => ({
      id: module.id,
      label: module.label,
      version: module.version,
      resourceTypes: [...module.resourceTypes.values()].map((type) => ({
        name: type.name,
        cedarType: type.cedarType,
        label: type.label,
        description: type.description,
        scope: type.scope,
        attributes: Object.entries(type.attributes).map(([name, attribute]) => ({ name, ...attribute })),
        tags: type.tags,
      })),
      actions: [...definition.actions.values()]
        .filter((action) => action.module === module.id)
        .map((action) => ({
          id: action.id,
          label: action.label,
          description: action.description,
          resourceTypes: action.resourceTypes,
          level: action.level,
        })),
      events: [...definition.events.values()]
        .filter((event) => event.module === module.id)
        .map((event) => ({
          id: event.id,
          label: event.label,
          description: event.description,
          resourceTypes: event.resourceTypes,
        })),
      groups: [...definition.groups.values()]
        .filter((group) => group.module === module.id)
        .map((group) => ({
          id: group.id,
          label: group.label,
          description: group.description,
          ...(group.resourceType ? { resourceType: group.resourceType } : {}),
        })),
    })),
    ruleKinds: [...definition.ruleKinds.values()].map((kind) => ({
      kind: kind.kind,
      label: kind.label,
      fields: kind.fields.map((field) => ({ name: field.name, label: field.label, type: field.type })),
    })),
  };
}

const intParam = (value: string | null) => (value && /^\d+$/.test(value) ? Number(value) : undefined);

function principalFrom(value: unknown): PrincipalRef {
  const principal = value as { type?: unknown; id?: unknown } | null;
  if (
    !principal ||
    typeof principal.id !== "string" ||
    !["user", "team", "service_account"].includes(String(principal.type))
  ) {
    throw new CorePlatformAdminError("invalid", "Choose a user, team or service account.");
  }
  return { type: principal.type as PrincipalRef["type"], id: principal.id };
}

const uuid = z.uuid();
const recordSchema = decisionRecordSchema;

/** The timestamp inside a UUIDv7, in milliseconds. */
function uuidTime(id: string): number {
  return Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16);
}

/** Why a record's times are outside the window backends may report in, or null. */
function timeProblem(record: { id: string; at: string }, now: number): string | null {
  const tooFar = (time: number) => time > now + 10 * 60_000 || time < now - 24 * 3_600_000;
  if (tooFar(Date.parse(record.at))) return "at is more than 10 minutes ahead or 24 hours behind";
  if (tooFar(uuidTime(record.id))) return "the id's timestamp is more than 10 minutes ahead or 24 hours behind";
  return null;
}

/** The labels for the people and service accounts records name: emails and names. */
async function principalLabels(
  db: AuthzInternals["db"],
  principals: { type: "user" | "service_account"; id: string }[],
): Promise<Map<string, string>> {
  const userIds = [...new Set(principals.filter((p) => p.type === "user").map((p) => p.id))];
  const accountIds = [...new Set(principals.filter((p) => p.type === "service_account").map((p) => p.id))];
  const labels = new Map<string, string>();
  if (userIds.length)
    for (const row of await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(inArray(users.id, userIds)))
      labels.set(row.id, row.email);
  if (accountIds.length)
    for (const row of await db
      .select({ id: serviceAccounts.id, name: serviceAccounts.name })
      .from(serviceAccounts)
      .where(inArray(serviceAccounts.id, accountIds)))
      labels.set(row.id, row.name);
  return labels;
}

/** Why a decision record is invalid, or null (contracts/http.md, "Decision records"). */
function recordProblem(record: z.infer<typeof recordSchema>, now: number): string | null {
  const time = timeProblem(record, now);
  if (time) return time;
  if (record.items) {
    if (record.items.some((item) => item.resource.type !== record.resource.type))
      return "every item must have the record's resource type";
    const anyDenied = record.items.some((item) => item.decision === "deny");
    if ((record.decision === "deny") !== anyDenied)
      return "a batch's decision must be deny exactly when an item is denied";
    const union = new Set(record.items.flatMap((item) => item.policies));
    if (union.size !== new Set(record.policies).size || [...union].some((id) => !record.policies.includes(id)))
      return "a batch's policies must be the union of its items' policies";
  } else if (!record.resource.id) return "a single decision needs the resource's id";
  return null;
}

function backendRoutes(internals: AuthzInternals): AuthzRoute[] {
  return [
    {
      method: "GET",
      path: "/bundles/:orgId",
      api: {
        summary: "An org's authorization bundle, for a backend that decides locally",
        description:
          "Answers 304 when `If-None-Match` holds the bundle's current ETag. Backends poll this at least once a minute.",
        auth: "backend",
        params: z.object({ orgId: z.uuid() }),
        responses: { 200: bundleSchema, 304: null },
        errors: ["not_found"],
      },
      handle: async (request, params) => {
        if (!(await verifyBackendCredential(internals.db, request))) return unauthenticated();
        const orgId = params.orgId as string;
        if (!uuid.safeParse(orgId).success) return notFoundResponse();
        const [org] = await internals.db
          .select({ id: orgs.id })
          .from(orgs)
          .where(and(eq(orgs.id, orgId), isNull(orgs.removedAt)));
        if (!org) return notFoundResponse();
        const versions = await readVersions(internals.db, orgId);
        const etag = `"${versions.key}.${definitionFingerprint(internals.definition)}"`;
        if (request.headers.get("if-none-match") === etag)
          return new Response(null, { status: 304, headers: { etag, "cache-control": "no-store" } });
        const bundle = await loadBundle(internals.db, internals.definition, orgId, versions);
        return Response.json(bundle, { headers: { etag, "cache-control": "no-store" } });
      },
    },
    {
      method: "POST",
      path: "/decisions",
      api: {
        summary: "Record decisions a backend made, for the audit log",
        description:
          "All or nothing: one invalid record refuses the batch, and `problems` names each by its index. A resent record (the same id) counts once.",
        auth: "backend",
        body: decisionsBody,
        responses: { 202: z.strictObject({ accepted: z.number().int().nonnegative() }) },
        errors: ["invalid"],
      },
      handle: async (request) => {
        const credential = await verifyBackendCredential(internals.db, request);
        if (!credential) return unauthenticated();
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return errorResponse("invalid", "The body must be JSON.", {
            problems: [{ index: -1, reason: "The body must be JSON." }],
          });
        }
        const records = (body as { records?: unknown })?.records;
        if (!Array.isArray(records) || records.length < 1 || records.length > 500) {
          return errorResponse("invalid", "Send 1 to 500 records.", {
            problems: [{ index: -1, reason: "Send 1 to 500 records." }],
          });
        }
        const now = Date.now();
        const problems: { index: number; reason: string }[] = [];
        const parsed: (z.infer<typeof recordSchema> & { index: number })[] = [];
        records.forEach((value, index) => {
          const result = recordSchema.safeParse(value);
          if (!result.success)
            problems.push({
              index,
              reason: result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
            });
          else {
            const problem = recordProblem(result.data, now);
            if (problem) problems.push({ index, reason: problem });
            else parsed.push({ ...result.data, index });
          }
        });
        const orgIds = [...new Set(parsed.map((record) => record.org))];
        const known = orgIds.length
          ? new Set(
              (await internals.db.select({ id: orgs.id }).from(orgs).where(inArray(orgs.id, orgIds))).map(
                (row) => row.id,
              ),
            )
          : new Set<string>();
        parsed.forEach((record) => {
          if (!known.has(record.org)) problems.push({ index: record.index, reason: "unknown org" });
        });
        if (problems.length > 0)
          return errorResponse("invalid", "Some records aren't valid; nothing was recorded.", {
            problems: problems.sort((a, b) => a.index - b.index),
          });

        const labels = await principalLabels(
          internals.db,
          parsed.map((record) => record.principal),
        );
        const rows: DecisionRecord[] = parsed.map((record) => ({
          id: record.id,
          at: new Date(record.at),
          orgId: record.org,
          appId: record.app ?? null,
          actor: {
            type: record.principal.type,
            id: record.principal.id,
            label: labels.get(record.principal.id) ?? record.principal.id,
          },
          source: credential.name,
          action: record.action,
          resourceType: record.resource.type,
          resourceId: record.items ? null : (record.resource.id ?? null),
          allowed: record.decision === "allow",
          policies: record.policies,
          ...(record.items
            ? {
                items: record.items.map((item) => ({
                  action: record.action,
                  resourceType: item.resource.type,
                  resourceId: item.resource.id,
                  allowed: item.decision === "allow",
                  policies: item.policies,
                  ...(item.error ? { error: item.error } : {}),
                })),
              }
            : {}),
          details: { backend: credential.name, ...(record.error ? { error: record.error } : {}) },
        }));
        await recordDecisions(internals.db, rows, { ignoreDuplicates: true });
        return json({ accepted: rows.length }, 202);
      },
    },
    {
      method: "POST",
      path: "/events",
      api: {
        summary: "Record module events a backend recorded, for the audit log",
        description:
          "Feature 011. All or nothing: one invalid event refuses the batch, and `problems` names each by its index, with the same reasons the Go and Python SDKs give. A resent event (the same id) counts once. Whether the module is on in the App was checked when the event was recorded, so it isn't checked again.",
        auth: "backend",
        body: eventsBody,
        responses: { 202: z.strictObject({ accepted: z.number().int().nonnegative() }) },
        errors: ["invalid"],
      },
      handle: async (request) => {
        const credential = await verifyBackendCredential(internals.db, request);
        if (!credential) return unauthenticated();
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return errorResponse("invalid", "The body must be JSON.", {
            problems: [{ index: -1, reason: "The body must be JSON." }],
          });
        }
        const records = (body as { records?: unknown })?.records;
        if (!Array.isArray(records) || records.length < 1 || records.length > 500) {
          return errorResponse("invalid", "Send 1 to 500 records.", {
            problems: [{ index: -1, reason: "Send 1 to 500 records." }],
          });
        }
        const now = Date.now();
        const problems: { index: number; reason: string }[] = [];
        const parsed: (z.infer<typeof eventRecordSchema> & { index: number })[] = [];
        records.forEach((value, index) => {
          const result = eventRecordSchema.safeParse(value);
          if (!result.success)
            problems.push({
              index,
              reason: result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
            });
          else {
            const problem = timeProblem(result.data, now);
            if (problem) problems.push({ index, reason: problem });
            else parsed.push({ ...result.data, index });
          }
        });
        // Every App an org has had, removed ones too: an event recorded before its App was removed still belongs.
        const orgIds = [...new Set(parsed.map((record) => record.org))];
        const live = orgIds.length
          ? new Set(
              (
                await internals.db
                  .select({ id: orgs.id })
                  .from(orgs)
                  .where(and(inArray(orgs.id, orgIds), isNull(orgs.removedAt)))
              ).map((row) => row.id),
            )
          : new Set<string>();
        const appsByOrg = new Map<string, Set<string>>();
        if (live.size)
          for (const row of await internals.db
            .select({ id: apps.id, orgId: apps.orgId })
            .from(apps)
            .where(inArray(apps.orgId, [...live]))) {
            const set = appsByOrg.get(row.orgId) ?? new Set<string>();
            set.add(row.id);
            appsByOrg.set(row.orgId, set);
          }
        const allModules = new Set([...internals.definition.modules.keys()]);
        const rows: ModuleEventRow[] = [];
        const labels = await principalLabels(
          internals.db,
          parsed.flatMap((record) => (record.principal ? [record.principal] : [])),
        );
        for (const record of parsed) {
          if (!live.has(record.org)) {
            problems.push({ index: record.index, reason: "the org isn't available" });
            continue;
          }
          const orgApps = appsByOrg.get(record.org) ?? new Set<string>();
          const resource = record.resource
            ? { type: record.resource.type, id: record.resource.id ?? "", appId: record.app ?? null }
            : undefined;
          // On delivery the module gate is lifted (FR-012): every App of the org counts, with every module on.
          const checked = eventProblem(
            internals.definition,
            {
              apps: orgApps,
              disabledApps: new Set(),
              appModules: new Map([...orgApps].map((app) => [app, allModules])),
            },
            {
              org: record.org,
              callerOrg: record.principal ? record.org : undefined,
              credentialApp: null,
              requestApp: null,
              app: resource ? null : (record.app ?? null),
              boundModule: null,
              action: record.action,
              resource,
              details: record.details,
            },
          );
          if ("reason" in checked) {
            problems.push({ index: record.index, reason: checked.reason });
            continue;
          }
          rows.push({
            id: record.id,
            at: new Date(record.at),
            orgId: record.org,
            appId: checked.appId,
            module: checked.module,
            actor: record.principal
              ? {
                  type: record.principal.type,
                  id: record.principal.id,
                  label: labels.get(record.principal.id) ?? record.principal.id,
                }
              : { type: "system", label: credential.name },
            action: record.action,
            resourceType: record.resource?.type ?? null,
            resourceId: record.resource?.id ?? null,
            source: credential.name,
            details: checked.details,
          });
        }
        if (problems.length > 0)
          return errorResponse("invalid", "Some events aren't valid; nothing was recorded.", {
            problems: problems.sort((a, b) => a.index - b.index),
          });
        await recordModuleEvents(internals.db, rows, { ignoreDuplicates: true });
        return json({ accepted: rows.length }, 202);
      },
    },
  ];
}

const READ: ErrorCode[] = ["not_found", "org_changed"];
const CHANGE: ErrorCode[] = ["not_found", "invalid", "forbidden_origin", "org_changed"];

export function registerRoutes(internals: AuthzInternals) {
  internals.routes.push(...backendRoutes(internals));
  internals.routes.push(
    route(internals, "GET", "/definition", async () => json(definitionView(internals)), {
      summary: "The installed modules' resource types, actions and groups",
      auth: "any",
      responses: { 200: definitionSchema },
      errors: READ,
    }),
    route(
      internals,
      "GET",
      "/capabilities",
      async ({ access, url }) => {
        const actions = (url.searchParams.get("actions") ?? "").split(",").filter(Boolean).slice(0, BATCH_LIMIT);
        const app = url.searchParams.get("app");
        // An action that doesn't apply to the Org or App is false, as in production, not a developer's usage error.
        const typeName = app ? "App" : "Org";
        const known = actions.filter((action) =>
          internals.definition.actions.get(action)?.resourceTypes.includes(typeName),
        );
        const capabilities = await access.capabilities(
          known,
          app ? { type: "platform::App", id: app } : { type: "platform::Org" },
        );
        for (const action of actions) capabilities.allowed[action] ??= false;
        return json(capabilities);
      },
      {
        summary: "Which of these actions the caller may take, in the org or one App",
        auth: "any",
        query: z.object({
          actions: z.string().meta({ description: `Comma-separated action ids, at most ${BATCH_LIMIT}.` }),
          app: z.uuid().optional().meta({ description: "Check in this App; the org when left out." }),
        }),
        responses: { 200: capabilitiesSchema },
        errors: READ,
      },
    ),
    // People, teams, service accounts and Apps for the screens' pickers.
    route(
      internals,
      "GET",
      "/directory",
      async ({ access, url }) => {
        await requireAllowed(actorFor(access), "platform:role:read");
        const orgId = access.identity.orgId as string;
        const query = `%${(url.searchParams.get("q") ?? "")
          .trim()
          .toLowerCase()
          .replaceAll(/[%_\\]/g, "")}%`;
        const { db } = internals;
        const [people, teamRows, accounts, appRows] = await Promise.all([
          db
            .select({ id: users.id, label: users.email, name: users.name })
            .from(orgMembers)
            .innerJoin(users, eq(users.id, orgMembers.userId))
            .where(
              and(
                eq(orgMembers.orgId, orgId),
                isNull(users.removedAt),
                sql`(lower(${users.email}) like ${query} or lower(${users.name}) like ${query})`,
              ),
            )
            .orderBy(users.email)
            .limit(50),
          db
            .select({ id: teams.id, label: teams.name })
            .from(teams)
            .where(and(eq(teams.orgId, orgId), isNull(teams.removedAt), sql`lower(${teams.name}) like ${query}`))
            .orderBy(teams.name)
            .limit(50),
          db
            .select({ id: serviceAccounts.id, label: serviceAccounts.name })
            .from(serviceAccounts)
            .where(
              and(
                eq(serviceAccounts.orgId, orgId),
                isNull(serviceAccounts.removedAt),
                sql`lower(${serviceAccounts.name}) like ${query}`,
              ),
            )
            .orderBy(serviceAccounts.name)
            .limit(50),
          appNames(db, orgId),
        ]);
        return json({
          principals: [
            ...people.map((p) => ({ type: "user", id: p.id, label: p.label, detail: p.name })),
            ...teamRows.map((t) => ({ type: "team", id: t.id, label: t.label })),
            ...accounts.map((a) => ({ type: "service_account", id: a.id, label: a.label })),
          ],
          apps: appRows,
        });
      },
      {
        summary: "People, teams, service accounts and Apps matching a search, for pickers",
        auth: "any",
        query: z.object({ q: z.string().optional() }),
        responses: { 200: directorySchema },
        errors: READ,
      },
    ),
    // Every role and permission set the org can use, as one page (research R9).
    route(
      internals,
      "GET",
      "/roles",
      async ({ access, url }) =>
        json(
          wholeList(
            await listRoles(
              access,
              url.searchParams.get("module") ? { module: url.searchParams.get("module") as string } : {},
            ),
          ),
        ),
      {
        summary: "Every role the org can use, built-in and custom",
        auth: "any",
        query: z.object({ module: z.string().optional().meta({ description: "Only this module's built-in roles." }) }),
        responses: { 200: pageOf(roleSummarySchema) },
        errors: READ,
      },
    ),
    route(
      internals,
      "POST",
      "/roles",
      async ({ access, request }) => {
        const body = await readJson(request);
        return json(
          await createRole(access, {
            name: String(body.name ?? ""),
            ...(typeof body.description === "string" ? { description: body.description } : {}),
            scope: body.scope === "org" ? "org" : "app",
            permissionSetIds: Array.isArray(body.permissionSetIds) ? body.permissionSetIds.map(String) : [],
          }),
          201,
        );
      },
      {
        summary: "Create a custom role from permission sets",
        auth: "any",
        body: createRoleBody,
        responses: { 201: roleSummarySchema },
        errors: [...CHANGE, "taken"],
      },
    ),
    route(
      internals,
      "GET",
      "/roles/:id",
      async ({ access, params }) => json(await getRole(access, { id: params.id as string })),
      {
        summary: "A role",
        auth: "any",
        params: idParams,
        responses: { 200: roleSummarySchema },
        errors: READ,
      },
    ),
    route(
      internals,
      "PATCH",
      "/roles/:id",
      async ({ access, params, request }) => {
        const body = await readJson(request);
        return json(
          await updateRole(access, {
            id: params.id as string,
            ...(body.name !== undefined ? { name: String(body.name) } : {}),
            ...(body.description !== undefined ? { description: String(body.description) } : {}),
            ...(Array.isArray(body.permissionSetIds) ? { permissionSetIds: body.permissionSetIds.map(String) } : {}),
          }),
        );
      },
      {
        summary: "Rename a custom role, or change its description or permission sets",
        auth: "any",
        params: idParams,
        body: updateRoleBody,
        responses: { 200: roleSummarySchema },
        errors: [...CHANGE, "taken", "escalation", "lockout"],
      },
    ),
    route(
      internals,
      "POST",
      "/roles/:id/copy",
      async ({ access, params, request }) => {
        const body = await readJson(request);
        return json(await copyRole(access, { id: params.id as string, name: String(body.name ?? "") }), 201);
      },
      {
        summary: "Copy a role as a new custom role",
        auth: "any",
        params: idParams,
        body: z.object({ name: z.string() }),
        responses: { 201: roleSummarySchema },
        errors: [...CHANGE, "taken"],
      },
    ),
    route(
      internals,
      "DELETE",
      "/roles/:id",
      async ({ access, params, url }) => {
        await removeRole(access, {
          id: params.id as string,
          confirmAssignments: intParam(url.searchParams.get("confirm")) ?? -1,
        });
        return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
      },
      {
        summary: "Remove a custom role and its assignments",
        auth: "any",
        params: idParams,
        query: z.object({
          confirm: z.coerce.number().int().min(0).meta({ description: "The number of assignments this removes." }),
        }),
        responses: { 204: null },
        errors: [...CHANGE, "lockout"],
      },
    ),
    route(
      internals,
      "GET",
      "/permission-sets",
      async ({ access, url }) => {
        const kind = url.searchParams.get("kind");
        return json(
          wholeList(await listPermissionSets(access, kind === "role" || kind === "guardrail" ? { kind } : {})),
        );
      },
      {
        summary: "Every permission set and guardrail the org can use",
        auth: "any",
        query: z.object({ kind: z.enum(["role", "guardrail"]).optional() }),
        responses: { 200: pageOf(permissionSetSummarySchema) },
        errors: READ,
      },
    ),
    route(
      internals,
      "GET",
      "/permission-sets/:id",
      async ({ access, params, url }) => {
        const version = intParam(url.searchParams.get("version"));
        return json(await getPermissionSet(access, { id: params.id as string, ...(version ? { version } : {}) }));
      },
      {
        summary: "A permission set or guardrail, at its current or an earlier version",
        auth: "any",
        params: idParams,
        query: z.object({ version: z.coerce.number().int().positive().optional() }),
        responses: { 200: permissionSetDetailSchema },
        errors: READ,
      },
    ),
    route(
      internals,
      "POST",
      "/permission-sets/preview",
      async ({ access, request }) =>
        json(await previewPermissionSet(access, (await readJson(request)) as PermissionSetDraft)),
      {
        summary: "Preview a permission set change: its summary, what changes, who it affects and any problems",
        auth: "any",
        body: permissionSetDraftSchema,
        responses: { 200: permissionSetPreviewSchema },
        errors: CHANGE,
      },
    ),
    route(
      internals,
      "PUT",
      "/permission-sets",
      async ({ access, request }) => {
        const body = (await readJson(request)) as PermissionSetDraft & { baseVersion?: number | null };
        return json(
          await savePermissionSet(access, {
            ...body,
            baseVersion: typeof body.baseVersion === "number" ? body.baseVersion : null,
          }),
        );
      },
      {
        summary: "Create a permission set or guardrail, or save a new version of one",
        auth: "any",
        body: savePermissionSetBody,
        responses: { 200: permissionSetDetailSchema },
        errors: [...CHANGE, "taken", "stale", "escalation", "lockout"],
      },
    ),
    route(
      internals,
      "POST",
      "/permission-sets/:id/rollback",
      async ({ access, params, request }) => {
        const body = await readJson(request);
        return json(
          await rollbackPermissionSet(access, {
            id: params.id as string,
            toVersion: Number(body.toVersion),
            baseVersion: Number(body.baseVersion),
          }),
        );
      },
      {
        summary: "Save an earlier version of a permission set as its new current version",
        auth: "any",
        params: idParams,
        body: rollbackBody,
        responses: { 200: permissionSetDetailSchema },
        errors: [...CHANGE, "taken", "stale", "escalation", "lockout"],
      },
    ),
    route(
      internals,
      "DELETE",
      "/permission-sets/:id",
      async ({ access, params }) => {
        await removePermissionSet(access, { id: params.id as string });
        return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
      },
      {
        summary: "Remove a custom permission set or guardrail",
        auth: "any",
        params: idParams,
        responses: { 204: null },
        errors: [...CHANGE, "lockout"],
      },
    ),
  );
  internals.routes.push(
    route(
      internals,
      "POST",
      "/simulate",
      async ({ access, request }) => {
        const body = await readJson(request);
        if (typeof body.action !== "string" || !body.resource || typeof body.resource !== "object") {
          throw new CorePlatformAdminError("invalid", "Choose a principal, an action and a resource.");
        }
        return json(
          await simulate(access, {
            principal: principalFrom(body.principal),
            action: body.action,
            resource: body.resource as ResourceRef,
          }),
        );
      },
      {
        summary: "Simulate a decision for a principal, an action and a resource, with the reasons",
        auth: "any",
        body: simulateBody,
        responses: { 200: explanationSchema },
        errors: CHANGE,
      },
    ),
    route(
      internals,
      "GET",
      "/effective",
      async ({ access, url }) => {
        const principal = principalFrom({
          type: url.searchParams.get("principalType"),
          id: url.searchParams.get("principalId"),
        });
        const module = url.searchParams.get("module");
        return json(
          await effectivePermissions(access, {
            principal,
            appId: url.searchParams.get("app") || null,
            ...(module ? { module } : {}),
          }),
        );
      },
      {
        summary: "A principal's effective permissions, for the org or one App",
        auth: "any",
        query: effectiveQuery,
        responses: { 200: effectivePermissionsSchema },
        errors: [...READ, "invalid"],
      },
    ),
  );
  internals.routes.push(
    route(
      internals,
      "GET",
      "/assignments",
      async ({ access, url }) => {
        const type = url.searchParams.get("principalType");
        const id = url.searchParams.get("principalId");
        return json(
          await listAssignments(access, {
            ...(url.searchParams.get("role") ? { roleId: url.searchParams.get("role") as string } : {}),
            ...(type && id ? { principal: { type: type as PrincipalRef["type"], id } } : {}),
            ...(url.searchParams.get("app") ? { appId: url.searchParams.get("app") as string } : {}),
            cursor: url.searchParams.get("cursor"),
            limit: limitOf(url),
          }),
        );
      },
      {
        summary: "Role assignments, by role, principal or App",
        auth: "any",
        query: assignmentsQuery,
        responses: { 200: assignmentPage },
        errors: READ,
      },
    ),
    route(
      internals,
      "POST",
      "/assignments",
      async ({ access, request }) => {
        const body = await readJson(request);
        const appId = body.appId === null || body.appId === undefined ? null : String(body.appId);
        return json(
          await assignRole(access, {
            roleId: String(body.roleId ?? ""),
            principal: principalFrom(body.principal),
            appId,
          }),
          201,
        );
      },
      {
        summary: "Assign a role to a user, team or service account, for the org or one App",
        auth: "any",
        body: assignBody,
        responses: { 201: assignmentSchema },
        errors: [...CHANGE, "taken", "escalation"],
      },
    ),
    route(
      internals,
      "DELETE",
      "/assignments/:id",
      async ({ access, params }) => {
        await unassignRole(access, { id: params.id as string });
        return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
      },
      {
        summary: "Remove a role assignment",
        auth: "any",
        params: idParams,
        responses: { 204: null },
        errors: [...CHANGE, "lockout"],
      },
    ),
  );
}
