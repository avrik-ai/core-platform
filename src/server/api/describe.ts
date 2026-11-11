/**
 * Route descriptions (feature 008, research R8). Every route under /api/core-platform/v1 carries one: its summary,
 * how callers authenticate, and Zod schemas for its parameters, query, body and responses. They produce the OpenAPI
 * document (scripts/generate-openapi.ts), the typed client in ./api, and the response checks in the route tests.
 */
import "server-only";

import type { z } from "zod";

import { internalsOf } from "../auth/internals";
import type { ErrorCode } from "./errors";

/**
 * How a route's callers authenticate:
 * - `any`: a session, a service account key, a personal token or a short-lived token;
 * - `session`: a person's own session (or, where noted, their personal token);
 * - `backend`: an installation's backend credential;
 * - `scim`: an org's SCIM token;
 * - `none`: no credential.
 */
export type RouteAuth = "any" | "session" | "backend" | "scim" | "none";

/** A non-JSON response, such as a CSV export or a template download. */
export type RawResponse = { contentType: string; description: string };

export type RouteResponse = z.ZodType | RawResponse | null;

export type RouteApi = {
  summary: string;
  description?: string;
  /** Defaults to the route group's tag. */
  tags?: string[];
  auth: RouteAuth;
  params?: z.ZodObject;
  query?: z.ZodObject;
  body?: z.ZodType;
  /** Success responses by status; `null` means no body (204, 304). */
  responses: Partial<Record<200 | 201 | 202 | 204 | 304, RouteResponse>>;
  /** The error codes the route can answer with, besides `unauthenticated` and `internal`. */
  errors?: ErrorCode[];
};

/** One served route: its method, its full path under the API prefix (":name" segments), and its description. */
export type DescribedRoute = { method: string; path: string; tag: string; api: RouteApi | undefined };

export const isRawResponse = (value: RouteResponse | undefined): value is RawResponse =>
  value !== null && value !== undefined && typeof (value as RawResponse).contentType === "string";

/** Every route the auth object's API handler serves, from every feature registered on it. */
export function describedRoutes(auth: object): DescribedRoute[] {
  const { parts } = internalsOf(auth as never);
  const routes: DescribedRoute[] = [];
  const seen = new Set<string>();
  for (const entry of parts.apiRoutes) {
    const listed = entry.routes
      ? entry.routes()
      : [{ method: entry.method, path: entry.path, tag: entry.tag ?? "auth", api: entry.api }];
    for (const route of listed) {
      const key = `${route.method} ${route.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      routes.push(route);
    }
  }
  return routes;
}

/** The described route a request matches, for tests that check responses against their schemas. */
export function routeFor(auth: object, method: string, path: string): DescribedRoute | undefined {
  const parts = path.split("?")[0]?.split("/").filter(Boolean) ?? [];
  return describedRoutes(auth).find((route) => {
    if (route.method !== method) return false;
    const pattern = route.path.split("/").filter(Boolean);
    if (pattern.length !== parts.length) return false;
    return pattern.every((segment, index) => segment.startsWith(":") || segment === parts[index]);
  });
}

/** A feature's route table, listed for the description, with its paths under `prefix`. */
export function listRoutes(
  routes: { method: string; path: string; api?: RouteApi | undefined }[],
  prefix: string,
  tag: string,
): DescribedRoute[] {
  return routes.map((route) => ({ method: route.method, path: `${prefix}${route.path}`, tag, api: route.api }));
}
