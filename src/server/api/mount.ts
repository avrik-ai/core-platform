/**
 * Mounts a feature's route table on feature 003's apiHandler under its groups (feature 008). Unknown paths, wrong
 * methods and failures answer the one error shape (research R9), and every answer defaults to `no-store`. `under` is a
 * prefix the table's paths leave out, such as feature 004's "/authz".
 */
import "server-only";

import type { AuthParts } from "../auth/internals";
import { type AuthzRoute, matchRoute } from "../authz/internals";
import { describeError } from "../shared/log-error";
import { listRoutes } from "./describe";
import { errorResponse, RateLimitedError } from "./errors";

export function mountRoutes(
  parts: AuthParts,
  options: { baseURL: string; groups: string[]; routes: AuthzRoute[]; tag: string; label: string; under?: string },
) {
  const under = options.under ?? "";
  const prefix = new URL(`/api/core-platform/v1${under}`, options.baseURL).pathname;
  const handle = async (request: Request) => {
    const path = new URL(request.url).pathname.slice(prefix.length) || "/";
    const match = matchRoute(options.routes, request.method, path);
    if (match === "method") return errorResponse("method_not_allowed");
    if (!match) return errorResponse("not_found");
    try {
      const response = await match.route.handle(request, match.params);
      if (!response.headers.has("cache-control")) response.headers.set("cache-control", "no-store");
      return response;
    } catch (error) {
      // A service account key over its request limit (feature 008, FR-013a).
      if (error instanceof RateLimitedError) return error.response();
      console.error(`[core-platform] ${options.label} route failed`, describeError(error));
      return errorResponse("internal");
    }
  };
  const routes = () => listRoutes(options.routes, under, options.tag);
  for (const group of options.groups) {
    parts.apiRoutes.push({ method: "*", path: group, handle, routes });
    parts.apiRoutes.push({ method: "*", path: `${group}/*`, handle, routes });
  }
}
