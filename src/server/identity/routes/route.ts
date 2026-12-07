/**
 * The HTTP routes of single sign-on and SCIM under /api/core-platform/v1. Extension routes match by exact path or by a
 * `/*` prefix, so each group of routes is mounted as one prefix that matches its own paths. Every route is described for
 * the API (its `api`), authorized with Cedar through `authorizeRequest` with a 404 on denial, answered `no-store`, and
 * refused with the API's error body.
 */
import "server-only";

import type { DescribedRoute, RouteApi } from "../../api/describe";
import { errorResponse } from "../../api/errors";
import type { AuthParts } from "../../auth/internals";
import { SignInRequirementError } from "../../auth/requirements";
import { type Access, authorizeRequest } from "../../authz/access";
import { ProvisioningError } from "../../directory/provisioning";
import { RouteError } from "../route-error";
import { authz } from "../services";

export type RouteContext = { request: Request; url: URL; params: Record<string, string>; access: Access };

export type IdentityRoute = {
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** Under the group, with `:name` segments, such as "/org/domains/:domain/verify". */
  path: string;
  /** The action the caller needs on their org, or a function choosing it from the request (lifting vs requiring). */
  action: string | ((request: Request, params: Record<string, string>) => Promise<string>);
  api: RouteApi;
  handle: (context: RouteContext) => Promise<Response>;
};

const NO_STORE = { "cache-control": "no-store" };

export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
export const noContent = () => new Response(null, { status: 204, headers: NO_STORE });

/** The JSON object a request carries, or an `invalid` refusal. */
export async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = (await request.clone().json()) as unknown;
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // Fall through to the refusal.
  }
  throw new RouteError("invalid", "The request body must be a JSON object.");
}

function compile(path: string): { pattern: RegExp; names: string[] } {
  const names: string[] = [];
  const source = path
    .split("/")
    .map((segment) => {
      if (!segment.startsWith(":")) return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      names.push(segment.slice(1));
      return "([^/]+)";
    })
    .join("/");
  return { pattern: new RegExp(`^${source}$`), names };
}

/** Maps a thrown refusal to the API's error body; anything else is a bug, left for the platform to answer `internal`. */
export function refusal(error: unknown): Response {
  if (error instanceof RouteError) {
    return errorResponse(error.code, error.message === error.code ? undefined : error.message, error.extra);
  }
  if (error instanceof SignInRequirementError) return errorResponse(error.code, error.message);
  if (error instanceof ProvisioningError) {
    return error.code === "not-found" ? errorResponse("not_found") : errorResponse("invalid", error.message);
  }
  throw error;
}

/**
 * Mounts `routes` under `group` (such as "/org/domains"): one route for the group's own path and one for everything
 * below it, both answering only the declared routes. `auth: "none"` routes, such as SCIM's, authorize themselves.
 */
export function routeGroup(group: string, routes: IdentityRoute[]): AuthParts["apiRoutes"] {
  const compiled = routes.map((route) => ({ route, ...compile(route.path) }));
  const handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname.slice(url.pathname.indexOf("/api/core-platform/v1") + "/api/core-platform/v1".length);
    const matches = compiled.filter((candidate) => candidate.pattern.test(path));
    if (matches.length === 0) return errorResponse("not_found");
    const match = matches.find((candidate) => candidate.route.method === request.method);
    if (!match) return errorResponse("method_not_allowed");
    const values = match.pattern.exec(path)?.slice(1) ?? [];
    let params: Record<string, string>;
    try {
      params = Object.fromEntries(match.names.map((name, index) => [name, decodeURIComponent(values[index] ?? "")]));
    } catch {
      return errorResponse("not_found");
    }
    try {
      const action =
        typeof match.route.action === "string" ? match.route.action : await match.route.action(request, params);
      const result = await authorizeRequest(authz(), request, action, { type: "platform::Org" });
      if (result instanceof Response) return result;
      const response = await match.route.handle({ request, url, params, access: result.access });
      if (!response.headers.has("cache-control")) response.headers.set("cache-control", "no-store");
      return response;
    } catch (error) {
      return refusal(error);
    }
  };
  const described = (): DescribedRoute[] =>
    routes.map((route) => ({ method: route.method, path: route.path, tag: "identity", api: route.api }));
  return [
    { method: "*", path: group, handle, routes: described },
    { method: "*", path: `${group}/*`, handle, routes: described },
  ];
}
