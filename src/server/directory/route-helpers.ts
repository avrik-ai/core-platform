/** Route builders for feature 005's HTTP routes (contracts/http.md): org, identity and public routes. */
import "server-only";

import type { RouteApi } from "../api/describe";
import { errorResponse } from "../api/errors";
import type { RequestIdentity } from "../auth/identity";
import { authenticateRequest, unauthenticated } from "../auth/identity";
import { type Access, createAccess, notFoundResponse } from "../authz/access";
import type { AuthzRoute } from "../authz/internals";
import { orgChanged, originAllowed, readJson, refusal } from "../authz/routes";
import type { DirectoryInternals } from "./internals";

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
export const noContent = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
export { readJson };

type Context = { request: Request; params: Record<string, string>; url: URL };

/** A signed-in caller with a current org, as feature 004's routes. */
export function orgRoute(
  internals: DirectoryInternals,
  method: string,
  path: string,
  handler: (input: Context & { access: Access }) => Promise<Response>,
  api?: RouteApi,
): AuthzRoute {
  return {
    method,
    path,
    api,
    handle: async (request, params) => {
      const identity = await authenticateRequest(internals.auth, request);
      if (!identity) return unauthenticated();
      if (!originAllowed(internals.authz, request)) return errorResponse("forbidden_origin");
      const changed = orgChanged(identity, request);
      if (changed) return changed;
      if (!identity.orgId) return notFoundResponse();
      const access = createAccess(internals.authz, identity, {});
      try {
        return await handler({ access, request, params, url: new URL(request.url) });
      } catch (error) {
        return refusal(error);
      }
    },
  };
}

/**
 * A signed-in person acting on their own records, or joining (constitution Principle II v1.4.0). `sessionOnly`
 * refuses API keys and personal tokens, for changes a person makes in the console.
 */
export function identityRoute(
  internals: DirectoryInternals,
  method: string,
  path: string,
  options: { sessionOnly: boolean; api?: RouteApi },
  handler: (input: Context & { identity: RequestIdentity }) => Promise<Response>,
): AuthzRoute {
  return {
    method,
    path,
    api: options.api,
    handle: async (request, params) => {
      const identity = await authenticateRequest(internals.auth, request);
      if (!identity || identity.principal.type !== "user") return unauthenticated();
      if (options.sessionOnly && identity.via !== "session") return unauthenticated();
      if (!originAllowed(internals.authz, request)) return errorResponse("forbidden_origin");
      const changed = orgChanged(identity, request);
      if (changed) return changed;
      try {
        return await handler({ identity, request, params, url: new URL(request.url) });
      } catch (error) {
        return refusal(error);
      }
    },
  };
}

/** No credential: invitation lookups by their secret, and signed image links. */
export function publicRoute(
  method: string,
  path: string,
  handler: (input: Context) => Promise<Response>,
  api?: RouteApi,
): AuthzRoute {
  return {
    method,
    path,
    api,
    handle: async (request, params) => {
      try {
        return await handler({ request, params, url: new URL(request.url) });
      } catch (error) {
        return refusal(error);
      }
    },
  };
}

export const queryValue = (url: URL, name: string) => url.searchParams.get(name) ?? undefined;
export const queryInt = (url: URL, name: string) => {
  const value = url.searchParams.get(name);
  return value && /^\d+$/.test(value) ? Number(value) : undefined;
};
