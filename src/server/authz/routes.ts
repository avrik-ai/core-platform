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
import { orgMembers, orgs, users } from "../../db/schema/identity";
import { teams } from "../../db/schema/teams";
import { CorePlatformAdminError } from "../auth/admin";
import { authenticateRequest, type RequestIdentity, unauthenticated } from "../auth/identity";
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
import { BATCH_LIMIT, type DecisionRecord, recordDecisions } from "./audit";
import { verifyBackendCredential } from "./backend-credentials";
import type { ResourceRef } from "./declarations";
import { effectivePermissions, simulate } from "./explain";
import type { AuthzInternals, AuthzRoute } from "./internals";
import { loadBundle, readVersions } from "./snapshot";

type Handler = (input: {
  access: Access;
  request: Request;
  params: Record<string, string>;
  url: URL;
}) => Promise<Response>;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** Maps a refused admin action to its HTTP answer (contracts/http.md, "Common rules"). */
export function refusal(error: unknown): Response {
  if (!(error instanceof CorePlatformAdminError)) throw error;
  switch (error.code) {
    case "not-found":
      return notFoundResponse();
    case "invalid":
      return json(
        {
          error: "invalid",
          problems: error.detail?.problems ?? [error.message],
          ...(error.detail?.fields ? { fields: error.detail.fields } : {}),
        },
        422,
      );
    case "stale":
      return json({ error: "stale", message: error.message }, 409);
    case "taken":
      return json(
        { error: "taken", message: error.message, ...(error.detail?.field ? { field: error.detail.field } : {}) },
        409,
      );
    case "limit":
      return json({ error: "limit", message: error.message }, 429);
    case "managed":
      return json({ error: "managed", message: error.message }, 409);
    case "provider-not-configured":
      return json({ error: "provider_not_configured", message: error.message }, 409);
    case "sso-required":
      return json({ error: "sso_required", message: error.message }, 403);
    case "lockout":
      return json({ error: "lockout", message: error.message }, 409);
    case "escalation":
      return json({ error: "escalation", message: error.message, missing: error.detail?.missing ?? [] }, 403);
    default:
      return json({ error: "invalid", problems: [error.message] }, 422);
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

/** The header platform screens send inside the console shell: the org the page was rendered for (feature 007, R5). */
export const ORG_HEADER = "x-core-platform-org";

/**
 * Refuses a session request made from a page rendered for another org than the session's current one, such as a tab
 * left open after switching org in another tab, so it can't act on the wrong org (feature 007, research R5). Requests
 * without the header, from products and the test app, are unchanged.
 */
export function orgChanged(identity: RequestIdentity, request: Request): Response | null {
  const expected = request.headers.get(ORG_HEADER);
  if (!expected || identity.via !== "session" || expected === identity.orgId) return null;
  return json(
    {
      error: "org_changed",
      code: "org-changed",
      message: "This page is for another organization. Reload to continue.",
    },
    409,
  );
}

/** A route that needs a signed-in caller with a current org. */
export function route(internals: AuthzInternals, method: string, path: string, handler: Handler): AuthzRoute {
  return {
    method,
    path,
    handle: async (request, params) => {
      const identity = await authenticateRequest(internals.auth, request);
      if (!identity) return unauthenticated();
      if (!originAllowed(internals, request)) return json({ error: "forbidden_origin" }, 403);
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
      groups: [...definition.groups.values()]
        .filter((group) => group.module === module.id)
        .map((group) => ({
          id: group.id,
          label: group.label,
          description: group.description,
          ...(group.resourceType ? { resourceType: group.resourceType } : {}),
        })),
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
const uuidV7 = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
const policyIds = z.array(z.string().min(1).max(200)).max(1000);
const resourceShape = z.object({
  type: z.string().regex(/^[a-z][a-z0-9_]*::[A-Z][A-Za-z0-9]*$/),
  id: z.string().min(1).max(200).optional(),
});
const recordSchema = z.object({
  id: uuidV7,
  org: uuid,
  app: uuid.nullable().optional(),
  at: z.iso.datetime({ offset: true }),
  principal: z.object({ type: z.enum(["user", "service_account"]), id: uuid }),
  action: z
    .string()
    .regex(/^[a-z][a-z0-9-]*:[a-z0-9:*-]+$/)
    .max(200),
  resource: resourceShape,
  decision: z.enum(["allow", "deny"]),
  policies: policyIds,
  error: z.string().max(2000).nullable().optional(),
  items: z
    .array(
      z.object({
        resource: resourceShape.extend({ id: z.string().min(1).max(200) }),
        decision: z.enum(["allow", "deny"]),
        policies: policyIds,
        error: z.string().max(2000).nullable().optional(),
      }),
    )
    .min(1)
    .max(200)
    .optional(),
});

/** The timestamp inside a UUIDv7, in milliseconds. */
function uuidTime(id: string): number {
  return Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16);
}

/** Why a decision record is invalid, or null (contracts/http.md, "Decision records"). */
function recordProblem(record: z.infer<typeof recordSchema>, now: number): string | null {
  const tooFar = (time: number) => time > now + 10 * 60_000 || time < now - 24 * 3_600_000;
  if (tooFar(Date.parse(record.at))) return "at is more than 10 minutes ahead or 24 hours behind";
  if (tooFar(uuidTime(record.id))) return "the id's timestamp is more than 10 minutes ahead or 24 hours behind";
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
        const etag = `"${versions.key}"`;
        if (request.headers.get("if-none-match") === etag)
          return new Response(null, { status: 304, headers: { etag, "cache-control": "no-store" } });
        const bundle = await loadBundle(internals.db, internals.definition, orgId, versions);
        return Response.json(bundle, { headers: { etag, "cache-control": "no-store" } });
      },
    },
    {
      method: "POST",
      path: "/decisions",
      handle: async (request) => {
        const credential = await verifyBackendCredential(internals.db, request);
        if (!credential) return unauthenticated();
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return json({ error: "invalid", problems: [{ index: -1, reason: "The body must be JSON." }] }, 422);
        }
        const records = (body as { records?: unknown })?.records;
        if (!Array.isArray(records) || records.length < 1 || records.length > 500) {
          return json({ error: "invalid", problems: [{ index: -1, reason: "Send 1 to 500 records." }] }, 422);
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
          return json({ error: "invalid", problems: problems.sort((a, b) => a.index - b.index) }, 422);

        const userIds = [...new Set(parsed.filter((r) => r.principal.type === "user").map((r) => r.principal.id))];
        const accountIds = [
          ...new Set(parsed.filter((r) => r.principal.type === "service_account").map((r) => r.principal.id)),
        ];
        const labels = new Map<string, string>();
        if (userIds.length)
          for (const row of await internals.db
            .select({ id: users.id, email: users.email })
            .from(users)
            .where(inArray(users.id, userIds)))
            labels.set(row.id, row.email);
        if (accountIds.length)
          for (const row of await internals.db
            .select({ id: serviceAccounts.id, name: serviceAccounts.name })
            .from(serviceAccounts)
            .where(inArray(serviceAccounts.id, accountIds)))
            labels.set(row.id, row.name);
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
  ];
}

export function registerRoutes(internals: AuthzInternals) {
  internals.routes.push(...backendRoutes(internals));
  internals.routes.push(
    route(internals, "GET", "/definition", async () => json(definitionView(internals))),
    route(internals, "GET", "/capabilities", async ({ access, url }) => {
      const actions = (url.searchParams.get("actions") ?? "").split(",").filter(Boolean).slice(0, BATCH_LIMIT);
      const app = url.searchParams.get("app");
      const known = actions.filter((action) => internals.definition.actions.has(action));
      const capabilities = await access.capabilities(
        known,
        app ? { type: "platform::App", id: app } : { type: "platform::Org" },
      );
      for (const action of actions) capabilities.allowed[action] ??= false;
      return json(capabilities);
    }),
    // People, teams, service accounts and Apps for the screens' pickers.
    route(internals, "GET", "/directory", async ({ access, url }) => {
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
    }),
    route(internals, "GET", "/roles", async ({ access, url }) =>
      json(
        await listRoles(
          access,
          url.searchParams.get("module") ? { module: url.searchParams.get("module") as string } : {},
        ),
      ),
    ),
    route(internals, "POST", "/roles", async ({ access, request }) => {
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
    }),
    route(internals, "GET", "/roles/:id", async ({ access, params }) =>
      json(await getRole(access, { id: params.id as string })),
    ),
    route(internals, "PATCH", "/roles/:id", async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(
        await updateRole(access, {
          id: params.id as string,
          ...(body.name !== undefined ? { name: String(body.name) } : {}),
          ...(body.description !== undefined ? { description: String(body.description) } : {}),
          ...(Array.isArray(body.permissionSetIds) ? { permissionSetIds: body.permissionSetIds.map(String) } : {}),
        }),
      );
    }),
    route(internals, "POST", "/roles/:id/copy", async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(await copyRole(access, { id: params.id as string, name: String(body.name ?? "") }), 201);
    }),
    route(internals, "DELETE", "/roles/:id", async ({ access, params, url }) => {
      await removeRole(access, {
        id: params.id as string,
        confirmAssignments: intParam(url.searchParams.get("confirm")) ?? -1,
      });
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    }),
    route(internals, "GET", "/permission-sets", async ({ access, url }) => {
      const kind = url.searchParams.get("kind");
      return json(await listPermissionSets(access, kind === "role" || kind === "guardrail" ? { kind } : {}));
    }),
    route(internals, "GET", "/permission-sets/:id", async ({ access, params, url }) => {
      const version = intParam(url.searchParams.get("version"));
      return json(await getPermissionSet(access, { id: params.id as string, ...(version ? { version } : {}) }));
    }),
    route(internals, "POST", "/permission-sets/preview", async ({ access, request }) =>
      json(await previewPermissionSet(access, (await readJson(request)) as PermissionSetDraft)),
    ),
    route(internals, "PUT", "/permission-sets", async ({ access, request }) => {
      const body = (await readJson(request)) as PermissionSetDraft & { baseVersion?: number | null };
      return json(
        await savePermissionSet(access, {
          ...body,
          baseVersion: typeof body.baseVersion === "number" ? body.baseVersion : null,
        }),
      );
    }),
    route(internals, "POST", "/permission-sets/:id/rollback", async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(
        await rollbackPermissionSet(access, {
          id: params.id as string,
          toVersion: Number(body.toVersion),
          baseVersion: Number(body.baseVersion),
        }),
      );
    }),
    route(internals, "DELETE", "/permission-sets/:id", async ({ access, params }) => {
      await removePermissionSet(access, { id: params.id as string });
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    }),
  );
  internals.routes.push(
    route(internals, "POST", "/simulate", async ({ access, request }) => {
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
    }),
    route(internals, "GET", "/effective", async ({ access, url }) => {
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
    }),
  );
  internals.routes.push(
    route(internals, "GET", "/assignments", async ({ access, url }) => {
      const type = url.searchParams.get("principalType");
      const id = url.searchParams.get("principalId");
      return json(
        await listAssignments(access, {
          ...(url.searchParams.get("role") ? { roleId: url.searchParams.get("role") as string } : {}),
          ...(type && id ? { principal: { type: type as PrincipalRef["type"], id } } : {}),
          ...(url.searchParams.get("app") ? { appId: url.searchParams.get("app") as string } : {}),
          cursor: url.searchParams.get("cursor"),
        }),
      );
    }),
    route(internals, "POST", "/assignments", async ({ access, request }) => {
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
    }),
    route(internals, "DELETE", "/assignments/:id", async ({ access, params }) => {
      await unassignRole(access, { id: params.id as string });
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    }),
  );
}
