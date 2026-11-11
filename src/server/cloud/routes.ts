/**
 * Feature 006's HTTP routes (contracts/http.md), on feature 003's apiHandler. Each route parses the request and calls
 * the server function of the same name, which authorizes it. Temporary access is answered with no-store and never
 * logged.
 */
import "server-only";

import { authenticateRequest, unauthenticated } from "../auth/identity";
import { createAccess, notFoundResponse } from "../authz/access";
import type { AuthzRoute } from "../authz/internals";
import { originAllowed, readJson, refusal } from "../authz/routes";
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
    return json({ error: "connect_failed", code: error.code, message: error.message, ...error.detail }, 422);
  }
  if (error instanceof CloudUnavailableError) return json({ error: "unavailable", message: error.message }, 503);
  return refusal(error);
}

/** A signed-in caller with a current org; `?app=` (or the credential's App) is the current App. */
function cloudRoute(
  internals: CloudInternals,
  method: string,
  path: string,
  handler: (input: Context) => Promise<Response>,
  options: { appFromBody?: boolean } = {},
): AuthzRoute {
  return {
    method,
    path,
    handle: async (request, params) => {
      const identity = await authenticateRequest(internals.directory.auth, request);
      if (!identity) return unauthenticated();
      if (!originAllowed(internals.authz, request)) return json({ error: "forbidden_origin" }, 403);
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
    handler: (input: Context) => Promise<Response>,
    options?: { appFromBody?: boolean },
  ) => internals.routes.push(cloudRoute(internals, method, path, handler, options));

  route("GET", "/cloud/accounts", async ({ access, url }) =>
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
  route("GET", "/cloud/accounts/:accountId", async ({ access, params }) =>
    json(await getCloudAccount(access, { accountId: params.accountId ?? "" })),
  );
  route("PATCH", "/cloud/accounts/:accountId", async ({ access, params, request }) => {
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
  });
  route("POST", "/cloud/accounts/:accountId/test", async ({ access, params }) =>
    json(await testCloudAccount(access, { accountId: params.accountId ?? "" })),
  );
  route("POST", "/cloud/accounts/:accountId/disconnect", async ({ access, params, request }) => {
    const body = await readJson(request);
    return json(
      await disconnectCloudAccount(access, {
        accountId: params.accountId ?? "",
        base: String(body.base ?? ""),
        confirmName: String(body.confirmName ?? ""),
      }),
    );
  });
  route(
    "POST",
    "/cloud/accounts/:accountId/access",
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
  route("GET", "/cloud/usable", async ({ access, url }) =>
    json({ items: await usableCloudAccounts(access, { action: queryValue(url, "action") ?? "" }) }),
  );
  route("POST", "/cloud/connections", async ({ access, request }) => {
    const body = await readJson(request);
    return json(await startCloudConnection(access, body as Parameters<typeof startCloudConnection>[1]), 201);
  });
  route("GET", "/cloud/connections/:connectionId", async ({ access, params }) =>
    json(await getCloudConnection(access, { connectionId: params.connectionId ?? "" })),
  );
  route("GET", "/cloud/connections/:connectionId/template", async ({ access, params }) => {
    const template = await cloudConnectionTemplate(access, { connectionId: params.connectionId ?? "" });
    return new Response(template.body, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="${template.fileName}"`,
        "cache-control": "no-store",
      },
    });
  });
  route("POST", "/cloud/connections/:connectionId/complete", async ({ access, params, request }) => {
    const body = await readJson(request);
    return json(
      await completeCloudConnection(access, {
        connectionId: params.connectionId ?? "",
        roleArn: String(body.roleArn ?? ""),
        ...(typeof body.confirmAccountId === "string" ? { confirmAccountId: body.confirmAccountId } : {}),
      }),
    );
  });
  route("POST", "/cloud/connections/:connectionId/restart", async ({ access, params }) =>
    json(await restartCloudConnection(access, { connectionId: params.connectionId ?? "" })),
  );
  route("DELETE", "/cloud/connections/:connectionId", async ({ access, params }) => {
    await deleteCloudConnection(access, { connectionId: params.connectionId ?? "" });
    return noContent();
  });
  route("GET", "/cloud/setup", async ({ access }) => json(await getCloudSetup(access)));
  route("PATCH", "/cloud/setup", async ({ access, request }) => {
    const body = await readJson(request);
    return json(
      await updateCloudSetup(access, {
        base: String(body.base ?? ""),
        ...(body.defaultRegion !== undefined ? { defaultRegion: body.defaultRegion as string | null } : {}),
        ...(body.templateModules !== undefined ? { templateModules: body.templateModules as string[] | null } : {}),
      }),
    );
  });
}
