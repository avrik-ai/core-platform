/**
 * Feature 006's HTTP routes (contracts/http.md), on feature 003's apiHandler. Each route parses the request and calls
 * the server function of the same name, which authorizes it. Temporary access is answered with no-store and never
 * logged. Each carries its API description (feature 008, research R8).
 */
import "server-only";

import type { RouteApi } from "../api/describe";
import { errorResponse } from "../api/errors";
import { wholeList } from "../api/paging";
import { authenticateRequest, unauthenticated } from "../auth/identity";
import { createAccess, notFoundResponse } from "../authz/access";
import type { AuthzRoute } from "../authz/internals";
import { orgChanged, originAllowed, readJson, refusal } from "../authz/routes";
import { json, noContent, queryInt, queryValue } from "../directory/route-helpers";
import { cloudAccess, usableCloudAccounts } from "./access";
import {
  disconnectCloudAccount,
  getCloudAccount,
  listCloudAccounts,
  testCloudAccount,
  updateCloudAccount,
} from "./accounts";
import {
  accessBody,
  accessQuery,
  accountParams,
  CHANGE_ERRORS,
  cloudAccountDetailsSchema,
  cloudAccountListSchema,
  cloudAccountSummarySchema,
  cloudCheckSchema,
  cloudConnectionSetupSchema,
  cloudSetupSchema,
  cloudTemporaryAccessSchema,
  completeConnectionBody,
  connectionParams,
  disconnectBody,
  listAccountsQuery,
  READ_ERRORS,
  startConnectionBody,
  updateAccountBody,
  updateSetupBody,
  usableCloudAccountList,
  usableQuery,
} from "./api-schemas";
import {
  cloudConnectionTemplate,
  completeCloudConnection,
  deleteCloudConnection,
  getCloudConnection,
  restartCloudConnection,
  startCloudConnection,
} from "./connections";
import { CloudConnectionError, CloudUnavailableError } from "./errors";
import type { CloudInternals } from "./internals";
import { getCloudSetup, updateCloudSetup } from "./setup";

type Context = {
  request: Request;
  params: Record<string, string>;
  url: URL;
  access: ReturnType<typeof createAccess>;
};

/** Cloud refusals, then feature 004's. */
function cloudRefusal(error: unknown): Response {
  if (error instanceof CloudConnectionError) {
    // `code` says which step failed, such as `confirm_account` or `refused`, for the connect sheet.
    return errorResponse("connect_failed", error.message, { code: error.code, ...error.detail });
  }
  if (error instanceof CloudUnavailableError) return errorResponse("unavailable", error.message);
  return refusal(error);
}

/** A signed-in caller with a current org; `?app=` (or the credential's App) is the current App. */
function cloudRoute(
  internals: CloudInternals,
  method: string,
  path: string,
  handler: (input: Context) => Promise<Response>,
  options: { appFromBody?: boolean; api: RouteApi },
): AuthzRoute {
  return {
    method,
    path,
    api: options.api,
    handle: async (request, params) => {
      const identity = await authenticateRequest(internals.directory.auth, request);
      if (!identity) return unauthenticated();
      if (!originAllowed(internals.authz, request)) return errorResponse("forbidden_origin");
      // The console's second-tab guard (feature 007, research R5), as on every other platform screen's routes.
      const changed = orgChanged(identity, request);
      if (changed) return changed;
      if (!identity.orgId) return notFoundResponse();
      const url = new URL(request.url);
      let appId = url.searchParams.get("app") || null;
      if (options.appFromBody) {
        const body = await request
          .clone()
          .json()
          .catch(() => ({}));
        const fromBody = (body as { appId?: unknown }).appId;
        if (typeof fromBody === "string" && fromBody) appId = fromBody;
      }
      const access = createAccess(internals.authz, identity, appId ? { appId } : {});
      try {
        return await handler({ access, request, params, url });
      } catch (error) {
        return cloudRefusal(error);
      }
    },
  };
}

const optional = <T>(value: unknown, map: (value: unknown) => T): T | undefined =>
  value === undefined ? undefined : map(value);

export function registerRoutes(internals: CloudInternals) {
  const route = (
    method: string,
    path: string,
    api: Omit<RouteApi, "auth">,
    handler: (input: Context) => Promise<Response>,
    options: { appFromBody?: boolean } = {},
  ) =>
    internals.routes.push(cloudRoute(internals, method, path, handler, { ...options, api: { auth: "any", ...api } }));

  route(
    "GET",
    "/cloud/accounts",
    {
      summary: "List the cloud accounts you may see, with unfinished connections on the first page",
      query: listAccountsQuery,
      responses: { 200: cloudAccountListSchema },
      errors: [...READ_ERRORS, "invalid"],
    },
    async ({ access, url }) =>
      json(
        await listCloudAccounts(access, {
          ...optional(queryValue(url, "q"), (q) => ({ q: String(q) })),
          ...optional(queryValue(url, "provider"), (value) => ({ provider: String(value) as "aws" })),
          ...optional(queryValue(url, "status"), (value) => ({ status: String(value) as "connected" })),
          ...optional(queryValue(url, "app"), (value) => ({ appId: String(value) })),
          cursor: queryValue(url, "cursor") ?? null,
          ...optional(queryInt(url, "limit"), (value) => ({ limit: Number(value) })),
        }),
      ),
  );
  route(
    "GET",
    "/cloud/accounts/:accountId",
    {
      summary: "A cloud account with its recent checks and connections",
      params: accountParams,
      responses: { 200: cloudAccountDetailsSchema },
      errors: READ_ERRORS,
    },
    async ({ access, params }) => json(await getCloudAccount(access, { accountId: params.accountId ?? "" })),
  );
  route(
    "PATCH",
    "/cloud/accounts/:accountId",
    {
      summary: "Rename a cloud account, or change its Apps or regions",
      params: accountParams,
      body: updateAccountBody,
      responses: { 200: cloudAccountSummarySchema },
      errors: [...CHANGE_ERRORS, "stale", "taken"],
    },
    async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(
        await updateCloudAccount(access, {
          accountId: params.accountId ?? "",
          base: String(body.base ?? ""),
          ...(body.name !== undefined ? { name: body.name as string } : {}),
          ...(body.scope !== undefined ? { scope: body.scope as { kind: "org" } } : {}),
          ...(body.defaultRegion !== undefined ? { defaultRegion: body.defaultRegion as string | null } : {}),
          ...(body.allowedRegions !== undefined ? { allowedRegions: body.allowedRegions as string[] } : {}),
        }),
      );
    },
  );
  route(
    "POST",
    "/cloud/accounts/:accountId/test",
    {
      summary: "Test a cloud account now: at most 10 a minute",
      params: accountParams,
      responses: { 200: cloudCheckSchema },
      errors: [...CHANGE_ERRORS, "limit"],
    },
    async ({ access, params }) => json(await testCloudAccount(access, { accountId: params.accountId ?? "" })),
  );
  route(
    "POST",
    "/cloud/accounts/:accountId/disconnect",
    {
      summary: "Disconnect a cloud account: new access stops from the next request",
      params: accountParams,
      body: disconnectBody,
      responses: { 200: cloudAccountSummarySchema },
      errors: [...CHANGE_ERRORS, "stale"],
    },
    async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(
        await disconnectCloudAccount(access, {
          accountId: params.accountId ?? "",
          base: String(body.base ?? ""),
          confirmName: String(body.confirmName ?? ""),
        }),
      );
    },
  );
  route(
    "POST",
    "/cloud/accounts/:accountId/access",
    {
      summary: "Temporary AWS credentials for one module action on an account, in the current App",
      description:
        "The current App is `?app=` or the body's `appId`, else the credential's. Every refusal, by authorization or because the account isn't available in the App, is not found. Each request is one audit record, without the credentials.",
      params: accountParams,
      query: accessQuery,
      body: accessBody,
      responses: { 200: cloudTemporaryAccessSchema },
      errors: [...CHANGE_ERRORS, "unavailable"],
    },
    async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(
        await cloudAccess(access, {
          accountId: params.accountId ?? "",
          action: String(body.action ?? ""),
          ...(body.regions !== undefined ? { regions: body.regions as string[] } : {}),
          ...(body.durationSeconds !== undefined ? { durationSeconds: body.durationSeconds as number } : {}),
        }),
      );
    },
    { appFromBody: true },
  );
  route(
    "GET",
    "/cloud/usable",
    {
      summary: "The accounts available in the current App that you may use for an action",
      description: "The current App is `?app=`, else the credential's.",
      query: usableQuery,
      responses: { 200: usableCloudAccountList },
      errors: READ_ERRORS,
    },
    async ({ access, url }) =>
      json(wholeList(await usableCloudAccounts(access, { action: queryValue(url, "action") ?? "" }))),
  );
  route(
    "POST",
    "/cloud/connections",
    {
      summary: "Start connecting an AWS account, or reconnect a disconnected one",
      body: startConnectionBody,
      responses: { 201: cloudConnectionSetupSchema },
      errors: [...CHANGE_ERRORS, "taken", "limit", "provider_not_configured"],
    },
    async ({ access, request }) => {
      const body = await readJson(request);
      return json(await startCloudConnection(access, body as Parameters<typeof startCloudConnection>[1]), 201);
    },
  );
  route(
    "GET",
    "/cloud/connections/:connectionId",
    {
      summary: "A connection's setup again: its external ID, template and steps",
      params: connectionParams,
      responses: { 200: cloudConnectionSetupSchema },
      errors: [...READ_ERRORS, "provider_not_configured"],
    },
    async ({ access, params }) => json(await getCloudConnection(access, { connectionId: params.connectionId ?? "" })),
  );
  route(
    "GET",
    "/cloud/connections/:connectionId/template",
    {
      summary: "Download a connection's CloudFormation template",
      params: connectionParams,
      responses: {
        200: { contentType: "application/json", description: "The CloudFormation template, as a file attachment." },
      },
      errors: [...READ_ERRORS, "provider_not_configured"],
    },
    async ({ access, params }) => {
      const template = await cloudConnectionTemplate(access, { connectionId: params.connectionId ?? "" });
      return new Response(template.body, {
        headers: {
          "content-type": "application/json; charset=utf-8",
          "content-disposition": `attachment; filename="${template.fileName}"`,
          "cache-control": "no-store",
        },
      });
    },
  );
  route(
    "POST",
    "/cloud/connections/:connectionId/complete",
    {
      summary: "Complete a connection with the role ARN: the platform reaches the account before connecting it",
      description:
        "A role that can't be used is `connect_failed`, with `code` naming the step that failed, such as `refused` or `confirm_account`.",
      params: connectionParams,
      body: completeConnectionBody,
      responses: { 200: cloudAccountSummarySchema },
      errors: [...CHANGE_ERRORS, "connect_failed", "provider_not_configured"],
    },
    async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(
        await completeCloudConnection(access, {
          connectionId: params.connectionId ?? "",
          roleArn: String(body.roleArn ?? ""),
          ...(typeof body.confirmAccountId === "string" ? { confirmAccountId: body.confirmAccountId } : {}),
        }),
      );
    },
  );
  route(
    "POST",
    "/cloud/connections/:connectionId/restart",
    {
      summary: "Replace an unfinished connection with a new one, with a new external ID",
      params: connectionParams,
      responses: { 200: cloudConnectionSetupSchema },
      errors: [...CHANGE_ERRORS, "limit", "provider_not_configured"],
    },
    async ({ access, params }) =>
      json(await restartCloudConnection(access, { connectionId: params.connectionId ?? "" })),
  );
  route(
    "DELETE",
    "/cloud/connections/:connectionId",
    {
      summary: "Delete an unfinished connection",
      params: connectionParams,
      responses: { 204: null },
      errors: CHANGE_ERRORS,
    },
    async ({ access, params }) => {
      await deleteCloudConnection(access, { connectionId: params.connectionId ?? "" });
      return noContent();
    },
  );
  route(
    "GET",
    "/cloud/setup",
    {
      summary: "Connection setup: the default region, the modules templates include, and what they grant",
      responses: { 200: cloudSetupSchema },
      errors: READ_ERRORS,
    },
    async ({ access }) => json(await getCloudSetup(access)),
  );
  route(
    "PATCH",
    "/cloud/setup",
    {
      summary: "Change the default region or the modules new templates include",
      body: updateSetupBody,
      responses: { 200: cloudSetupSchema },
      errors: [...CHANGE_ERRORS, "stale"],
    },
    async ({ access, request }) => {
      const body = await readJson(request);
      return json(
        await updateCloudSetup(access, {
          base: String(body.base ?? ""),
          ...(body.defaultRegion !== undefined ? { defaultRegion: body.defaultRegion as string | null } : {}),
          ...(body.templateModules !== undefined ? { templateModules: body.templateModules as string[] | null } : {}),
        }),
      );
    },
  );
}
