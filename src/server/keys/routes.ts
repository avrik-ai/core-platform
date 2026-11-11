/**
 * Feature 008's service account and key routes (contracts/http.md, "Routes this feature adds"), on feature 003's
 * apiHandler under /service-accounts. Each route parses the request and calls the server function of the same name,
 * which authorizes it; a denial is the same 404 as a missing record (constitution Principle II). Errors are ErrorBody
 * and lists are `{ items, next }` (research R9).
 */
import "server-only";

import { z } from "zod";

import { KEY_OVERLAPS, SERVICE_ACCOUNT_KEY_DAYS } from "../../db/schema/constants";
import type { RouteApi } from "../api/describe";
import { ERROR_STATUS, type ErrorCode, errorResponse } from "../api/errors";
import { pageQuery } from "../api/paging";
import { CorePlatformAdminError } from "../auth/admin";
import { authenticateRequest } from "../auth/identity";
import { type Access, createAccess } from "../authz/access";
import { actorFor } from "../authz/admin";
import type { AuthzRoute } from "../authz/internals";
import { orgChanged, originAllowed, readJson } from "../authz/routes";
import { json, noContent, queryInt, queryValue } from "../directory/route-helpers";
import type { KeysInternals } from "./internals";
import { createKeyAs, revokeKeyAs, rotateKeyAs } from "./keys";
import {
  createServiceAccount,
  getServiceAccount,
  listServiceAccounts,
  removeServiceAccount,
  setServiceAccountStatus,
  updateServiceAccount,
} from "./service-accounts";

type Context = { access: Access; request: Request; params: Record<string, string>; url: URL };

/** Maps a refused change to its ErrorBody (contracts/http.md, "Common rules"). */
export function keysRefusal(error: unknown): Response {
  if (!(error instanceof CorePlatformAdminError)) throw error;
  const detail = error.detail ?? {};
  switch (error.code) {
    case "not-found":
      return errorResponse("not_found");
    case "invalid":
      return errorResponse("invalid", error.message, {
        problems: detail.problems ?? [error.message],
        ...(detail.fields ? { fields: detail.fields } : {}),
        ...(detail.field ? { field: detail.field } : {}),
      });
    case "taken":
      return errorResponse("taken", error.message, detail.field ? { field: detail.field } : {});
    case "escalation":
      return errorResponse("escalation", error.message, { missing: detail.missing ?? [] });
    default: {
      const code = error.code.replaceAll("-", "_");
      return code in ERROR_STATUS
        ? errorResponse(code as ErrorCode, error.message)
        : errorResponse("invalid", error.message, { problems: [error.message] });
    }
  }
}

/** A caller with a current org, as feature 004's routes: a session, a key, a personal token or a short-lived token. */
export function keysRoute(
  internals: KeysInternals,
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
      const changed = orgChanged(identity, request);
      if (changed) return changed;
      if (!identity.orgId) return errorResponse("not_found");
      const access = createAccess(internals.authz, identity, {});
      try {
        return await handler({ access, request, params, url: new URL(request.url) });
      } catch (error) {
        return keysRefusal(error);
      }
    },
  };
}

// The descriptions' schemas (research R8).

const iso = z.iso.datetime({ offset: true });

export const serviceAccountSummarySchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    description: z.string().nullable(),
    appId: z.uuid().nullable().meta({ description: "The App it belongs to; null for the org." }),
    appName: z.string().nullable(),
    status: z.enum(["active", "disabled"]),
    roles: z.array(z.strictObject({ roleName: z.string(), appName: z.string().nullable() })),
    usableKeys: z.number().int().nonnegative(),
    lastUsedAt: iso.nullable(),
    createdAt: iso,
    base: z.string().meta({ description: "Send back unchanged with an edit." }),
  })
  .meta({ id: "ServiceAccountSummary" });

export const keySummarySchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    prefix: z.string(),
    appId: z.uuid().nullable(),
    appName: z.string().nullable(),
    status: z.enum(["active", "expiring", "overlap", "expired", "revoked", "unusable"]),
    createdAt: iso,
    createdBy: z.string().nullable(),
    expiresAt: iso.nullable(),
    lastUsedAt: iso.nullable(),
    overlapEndsAt: iso.nullable(),
    refusedLast24h: z.number().int().nonnegative(),
    lastRefusedHour: iso.nullable(),
  })
  .meta({ id: "KeySummary" });

const serviceAccountDetailsSchema = serviceAccountSummarySchema
  .extend({
    keys: z.array(keySummarySchema),
    assignments: z.array(
      z.strictObject({
        id: z.uuid(),
        roleId: z.uuid(),
        roleName: z.string(),
        appId: z.uuid().nullable(),
        appName: z.string().nullable(),
      }),
    ),
    canManage: z.boolean(),
  })
  .meta({ id: "ServiceAccountDetails" });

const createdKeySchema = z
  .strictObject({
    key: z.string().meta({ description: "The full key. It's shown only in this response." }),
    summary: keySummarySchema,
  })
  .meta({ id: "CreatedKey" });

const rotatedKeySchema = createdKeySchema.extend({ old: keySummarySchema }).meta({ id: "RotatedKey" });

const idParams = z.object({ id: z.uuid() });
const keyParams = z.object({ id: z.uuid(), keyId: z.uuid() });
const READ_ERRORS: ErrorCode[] = ["not_found"];
const CHANGE_ERRORS: ErrorCode[] = ["not_found", "invalid", "forbidden_origin", "org_changed"];

export function registerRoutes(internals: KeysInternals) {
  const route = (method: string, path: string, api: RouteApi, handler: (input: Context) => Promise<Response>) =>
    internals.routes.push(keysRoute(internals, method, path, handler, api));

  route(
    "GET",
    "/service-accounts",
    {
      summary: "List the service accounts you may manage",
      auth: "any",
      query: pageQuery.extend({
        search: z.string().max(200).optional(),
        status: z.enum(["active", "disabled"]).optional(),
        app: z.uuid().optional().meta({ description: "Only service accounts that belong to this App." }),
      }),
      responses: {
        200: z.strictObject({
          items: z.array(serviceAccountSummarySchema),
          next: z.string().nullable(),
          canManageOrg: z.boolean(),
        }),
      },
      errors: [...READ_ERRORS, "invalid"],
    },
    async ({ access, url }) => {
      const search = queryValue(url, "search");
      const status = queryValue(url, "status");
      const app = queryValue(url, "app");
      const limit = queryInt(url, "limit");
      return json(
        await listServiceAccounts(access, {
          ...(search !== undefined ? { search } : {}),
          ...(status !== undefined ? { status: status as "active" } : {}),
          ...(app !== undefined ? { appId: app } : {}),
          cursor: queryValue(url, "cursor") ?? null,
          ...(limit !== undefined ? { limit } : {}),
        }),
      );
    },
  );

  route(
    "POST",
    "/service-accounts",
    {
      summary: "Create a service account for the org or one App",
      auth: "any",
      body: z.object({
        name: z.string(),
        description: z.string().nullable().optional(),
        appId: z.uuid().nullable().optional().meta({ description: "The App it belongs to, fixed once created." }),
      }),
      responses: { 201: serviceAccountSummarySchema },
      errors: [...CHANGE_ERRORS, "taken", "limit"],
    },
    async ({ access, request }) => {
      const body = await readJson(request);
      return json(await createServiceAccount(access, body as never), 201);
    },
  );

  route(
    "GET",
    "/service-accounts/:id",
    {
      summary: "A service account with its keys",
      auth: "any",
      params: idParams,
      responses: { 200: serviceAccountDetailsSchema },
      errors: READ_ERRORS,
    },
    async ({ access, params }) => json(await getServiceAccount(access, String(params.id))),
  );

  route(
    "PATCH",
    "/service-accounts/:id",
    {
      summary: "Rename a service account or change its description",
      auth: "any",
      params: idParams,
      body: z.object({ name: z.string().optional(), description: z.string().nullable().optional(), base: z.string() }),
      responses: { 200: serviceAccountSummarySchema },
      errors: [...CHANGE_ERRORS, "stale", "taken"],
    },
    async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(await updateServiceAccount(access, String(params.id), body as never));
    },
  );

  for (const [verb, status] of [
    ["disable", "disabled"],
    ["enable", "active"],
  ] as const) {
    route(
      "POST",
      `/service-accounts/:id/${verb}`,
      {
        summary:
          verb === "disable"
            ? "Disable a service account: its keys are refused from the next request"
            : "Enable a service account: its unexpired, unrevoked keys work again",
        auth: "any",
        params: idParams,
        responses: { 200: serviceAccountSummarySchema },
        errors: CHANGE_ERRORS,
      },
      async ({ access, params }) => json(await setServiceAccountStatus(access, String(params.id), { status })),
    );
  }

  route(
    "DELETE",
    "/service-accounts/:id",
    {
      summary: "Remove a service account, revoking its keys and removing its roles",
      auth: "any",
      params: idParams,
      query: z.object({
        confirmKeys: z.coerce.number().int().min(0).meta({ description: "The number of usable keys this revokes." }),
      }),
      responses: { 204: null },
      errors: CHANGE_ERRORS,
    },
    async ({ access, params, url }) => {
      await removeServiceAccount(access, String(params.id), { confirmKeys: queryInt(url, "confirmKeys") as number });
      return noContent();
    },
  );

  route(
    "POST",
    "/service-accounts/:id/keys",
    {
      summary: "Create a key. The full key is in this response only",
      auth: "any",
      params: idParams,
      body: z.object({
        name: z.string(),
        appId: z.uuid().nullable().optional().meta({ description: "Limit the key to one App." }),
        days: z.literal(SERVICE_ACCOUNT_KEY_DAYS),
      }),
      responses: { 201: createdKeySchema },
      errors: [...CHANGE_ERRORS, "taken", "limit", "escalation"],
    },
    async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(await createKeyAs(actorFor(access), String(params.id), body as never), 201);
    },
  );

  route(
    "POST",
    "/service-accounts/:id/keys/:keyId/rotate",
    {
      summary: "Rotate a key: a new key, shown once here, while the old one works for the overlap",
      auth: "any",
      params: keyParams,
      body: z.object({ overlap: z.enum(Object.keys(KEY_OVERLAPS) as [keyof typeof KEY_OVERLAPS]) }),
      responses: { 201: rotatedKeySchema },
      errors: [...CHANGE_ERRORS, "escalation"],
    },
    async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(
        await rotateKeyAs(actorFor(access), String(params.keyId), body as never, {
          serviceAccountId: String(params.id),
        }),
        201,
      );
    },
  );

  route(
    "DELETE",
    "/service-accounts/:id/keys/:keyId",
    {
      summary: "Revoke a key: it's refused from the next request",
      auth: "any",
      params: keyParams,
      responses: { 200: keySummarySchema },
      errors: CHANGE_ERRORS,
    },
    async ({ access, params }) =>
      json(await revokeKeyAs(actorFor(access), String(params.keyId), { serviceAccountId: String(params.id) })),
  );
}
