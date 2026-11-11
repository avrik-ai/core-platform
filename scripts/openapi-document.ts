/**
 * Builds the versioned API's OpenAPI 3.1 document from the route descriptions (feature 008, research R8). Used by
 * scripts/generate-openapi.ts, which writes src/api/openapi.json, and by the route coverage test.
 */

import { z } from "zod";
import { createDocument } from "zod-openapi";

import type { DescribedRoute, RouteApi, RouteAuth } from "../src/server/api/describe.ts";
import { isRawResponse } from "../src/server/api/describe.ts";
import { ERROR_STATUS, type ErrorCode, errorBody } from "../src/server/api/errors.ts";

export const API_PREFIX = "/api/core-platform/v1";

const SECURITY: Record<RouteAuth, Record<string, string[]>[]> = {
  any: [{ session: [] }, { bearer: [] }],
  session: [{ session: [] }, { bearer: [] }],
  backend: [{ backend: [] }],
  scim: [{ scim: [] }],
  none: [],
};

const TAG_DESCRIPTIONS: Record<string, string> = {
  auth: "Short-lived tokens and the keys that verify them (feature 003).",
  scim: "SCIM 2.0 provisioning, as RFC 7644 defines it (feature 003).",
  authz: "Roles, permission sets, assignments, decisions and backend bundles (feature 004).",
  directory: "Orgs, members, invitations, teams, Apps and a person's own settings (feature 005).",
  security: "Domains, single sign-on and SCIM tokens (feature 007).",
  cloud: "Cloud accounts and access to them (feature 006).",
  "service-accounts": "Service accounts and their API keys (feature 008).",
  audit: "The audit log, its export and retention (feature 008).",
  license: "License keys, paid modules and their seats (feature 009).",
  api: "This document.",
};

const STATUS_TEXT: Record<number, string> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "No content",
  304: "Not modified",
};

/** "/roles/:id" → "/roles/{id}". */
export const openApiPath = (path: string) => path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");

function operationId(route: DescribedRoute): string {
  const words = route.path
    .split("/")
    .filter(Boolean)
    .map((segment) => (segment.startsWith(":") ? `by-${segment.slice(1)}` : segment));
  return [route.method.toLowerCase(), ...words]
    .join("-")
    .replace(/[^A-Za-z0-9]+(.)/g, (_, next: string) => next.toUpperCase());
}

function errorResponses(api: RouteApi) {
  const codes = new Set<ErrorCode>([...(api.errors ?? []), "internal"]);
  if (api.auth !== "none") codes.add("unauthenticated");
  const byStatus = new Map<number, ErrorCode[]>();
  for (const code of codes) {
    const status = ERROR_STATUS[code];
    byStatus.set(status, [...(byStatus.get(status) ?? []), code]);
  }
  return Object.fromEntries(
    [...byStatus.entries()]
      .sort(([a], [b]) => a - b)
      .map(([status, list]) => [
        String(status),
        {
          description: `Error: ${list.sort().join(", ")}`,
          content: { "application/json": { schema: errorBody } },
        },
      ]),
  );
}

function successResponses(api: RouteApi) {
  return Object.fromEntries(
    Object.entries(api.responses).map(([status, response]) => {
      const description = STATUS_TEXT[Number(status)] ?? "OK";
      if (response === null || response === undefined) return [status, { description }];
      if (isRawResponse(response)) {
        return [
          status,
          {
            description: response.description,
            content: { [response.contentType]: { schema: z.string().meta({ format: "binary" }) } },
          },
        ];
      }
      return [status, { description, content: { "application/json": { schema: response } } }];
    }),
  );
}

export type DocumentResult = { document: Record<string, unknown>; undescribed: string[] };

export function buildDocument(routes: DescribedRoute[], version: string): DocumentResult {
  const undescribed: string[] = [];
  const paths: Record<string, Record<string, unknown>> = {};
  const tags = new Set<string>();
  for (const route of [...routes].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))) {
    if (!route.api) {
      undescribed.push(`${route.method} ${route.path}`);
      continue;
    }
    const api = route.api;
    const routeTags = api.tags ?? [route.tag];
    for (const tag of routeTags) tags.add(tag);
    const path = openApiPath(route.path);
    paths[path] ??= {};
    (paths[path] as Record<string, unknown>)[route.method.toLowerCase()] = {
      operationId: operationId(route),
      summary: api.summary,
      ...(api.description ? { description: api.description } : {}),
      tags: routeTags,
      security: SECURITY[api.auth],
      ...(api.params || api.query
        ? { requestParams: { ...(api.params ? { path: api.params } : {}), ...(api.query ? { query: api.query } : {}) } }
        : {}),
      ...(api.body ? { requestBody: { content: { "application/json": { schema: api.body } } } } : {}),
      responses: { ...successResponses(api), ...errorResponses(api) },
    };
  }
  const document = createDocument({
    openapi: "3.1.0",
    info: {
      title: "core-platform API",
      version,
      description:
        "The versioned REST API every core-platform console serves under /api/core-platform/v1. Minor versions only add to it; anything that changes or removes part of it ships in a major version.",
      license: { name: "Apache-2.0", identifier: "Apache-2.0" },
    },
    servers: [{ url: API_PREFIX }],
    tags: [...tags].sort().map((name) => ({ name, description: TAG_DESCRIPTIONS[name] ?? name })),
    components: {
      securitySchemes: {
        session: { type: "apiKey", in: "cookie", name: "better-auth.session_token", description: "A console session." },
        bearer: {
          type: "http",
          scheme: "bearer",
          description: "A service account key or personal token (acp_…), or a short-lived token from POST /auth/token.",
        },
        backend: { type: "http", scheme: "bearer", description: "An installation's backend credential (acb_…)." },
        scim: { type: "http", scheme: "bearer", description: "An org's SCIM token." },
      },
    },
    paths: paths as never,
  });
  return { document: document as unknown as Record<string, unknown>, undescribed };
}
