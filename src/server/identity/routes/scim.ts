/**
 * SCIM under /api/core-platform/v1:
 *
 * - `/org/scim/tokens`: listing needs `platform:sso:read`, creating and replacing `platform:sso:manage`, and revoking
 *   `platform:sso:remove`, which keeps working without a license where a product licenses the feature.
 * - `/scim/v2/*`: forwarded to the plugin's `/api/auth/scim/v2/*` through the auth handler, so its hooks and rate limit
 *   apply. The bearer token alone authorizes it. SCIM keeps working without a license, so people who leave still lose
 *   access.
 */
import "server-only";

import { z } from "zod";

import type { DescribedRoute, RouteApi } from "../../api/describe";
import { createScimToken, listScimTokens, replaceScimToken, revokeScimToken } from "../scim/tokens";
import { services } from "../services";
import { orgOf } from "./domains";
import { json, noContent, readJson, routeGroup } from "./route";

const tokenSchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
});

const tokenRoutes = routeGroup("/org/scim/tokens", [
  {
    method: "GET",
    path: "/org/scim/tokens",
    action: "platform:sso:read",
    api: {
      summary: "List the org's SCIM tokens",
      description: "Never includes a token, only its prefix.",
      auth: "any",
      responses: { 200: z.object({ items: z.array(tokenSchema), next: z.null() }) },
    },
    handle: async ({ access }) => json({ items: await listScimTokens(orgOf(access)), next: null }),
  },
  {
    method: "POST",
    path: "/org/scim/tokens",
    action: "platform:sso:manage",
    api: {
      summary: "Create a SCIM token",
      description:
        "Returns the token and the SCIM base URL for the identity provider. This is the only time the token appears. " +
        "The org needs a verified email domain first: SCIM provisions only people in its verified domains.",
      auth: "any",
      body: z.object({ name: z.string() }),
      responses: { 201: z.object({ id: z.string(), token: z.string(), baseUrl: z.string() }) },
      errors: ["invalid"],
    },
    handle: async ({ request, access }) =>
      json(await createScimToken(access, orgOf(access), await readJson(request)), 201),
  },
  {
    method: "POST",
    path: "/org/scim/tokens/:id/replace",
    action: "platform:sso:manage",
    api: {
      summary: "Replace a SCIM token's secret",
      description:
        "Returns a new token for the same connection, and the old one stops working at once. The people and teams it " +
        "provisioned stay managed by it, so give the identity provider the new token. This is the only time it appears.",
      auth: "any",
      params: z.object({ id: z.string() }),
      responses: { 200: z.object({ id: z.string(), token: z.string(), baseUrl: z.string() }) },
      errors: ["invalid", "not_found"],
    },
    handle: async ({ params, access }) => json(await replaceScimToken(access, orgOf(access), params.id as string)),
  },
  {
    method: "DELETE",
    path: "/org/scim/tokens/:id",
    action: "platform:sso:remove",
    api: {
      summary: "Revoke a SCIM token",
      description: "It stops working at once, and the people and teams it provisioned are no longer managed.",
      auth: "any",
      params: z.object({ id: z.string() }),
      responses: { 204: null },
    },
    handle: async ({ params, access }) => {
      await revokeScimToken(access, orgOf(access), params.id as string);
      return noContent();
    },
  },
]);

// The SCIM endpoints, described for the API document. Their bodies and errors are RFC 7644's, not this API's.

/** A SCIM response, described by its content type. */
const scimJson = (description: string) => ({ contentType: "application/scim+json", description });
const scimResource = z
  .object({})
  .catchall(z.unknown())
  .meta({ id: "ScimResource", description: "A SCIM resource or message, as RFC 7643 and RFC 7644 define it." });
const listQuery = z.object({
  filter: z.string().optional().meta({ description: 'A SCIM filter, such as `userName eq "ana@example.com"`.' }),
  startIndex: z.coerce.number().int().min(1).optional(),
  count: z.coerce.number().int().min(0).optional(),
  attributes: z.string().optional(),
  excludedAttributes: z.string().optional(),
});
const projectionQuery = z.object({ attributes: z.string().optional(), excludedAttributes: z.string().optional() });

function scimDescriptions(): DescribedRoute[] {
  const endpoint = (method: string, path: string, api: Omit<RouteApi, "auth" | "errors">): DescribedRoute => ({
    method,
    path: `/scim/v2${path}`,
    tag: "scim",
    api: {
      ...api,
      auth: "none",
      description:
        `${api.description ? `${api.description} ` : ""}Authorized by the org's SCIM bearer token. ` +
        "Bodies and errors are SCIM's (RFC 7644), in application/scim+json.",
      errors: [],
    },
  });
  const routes: DescribedRoute[] = [
    endpoint("GET", "/ServiceProviderConfig", {
      summary: "The SCIM features this service supports",
      responses: { 200: scimJson("The ServiceProviderConfig resource.") },
    }),
    endpoint("GET", "/Schemas", {
      summary: "The SCIM schemas this service uses",
      responses: { 200: scimJson("A ListResponse of Schema resources.") },
    }),
    endpoint("GET", "/Schemas/:id", {
      summary: "One SCIM schema",
      params: z.object({ id: z.string() }),
      responses: { 200: scimJson("The Schema resource.") },
    }),
    endpoint("GET", "/ResourceTypes", {
      summary: "The SCIM resource types this service serves",
      responses: { 200: scimJson("A ListResponse of ResourceType resources.") },
    }),
    endpoint("GET", "/ResourceTypes/:id", {
      summary: "One SCIM resource type",
      params: z.object({ id: z.string() }),
      responses: { 200: scimJson("The ResourceType resource.") },
    }),
  ];
  const kinds = [
    ["Users", "user", "A user is a member of the org with no roles, managed by the token's connection."],
    ["Groups", "group", "A group is a team of the org, managed by the token's connection."],
  ] as const;
  for (const [kind, singular, effect] of kinds) {
    const params = z.object({ id: z.string() });
    routes.push(
      endpoint("GET", `/${kind}`, {
        summary: `List the connection's ${singular}s`,
        query: listQuery,
        responses: { 200: scimJson(`A ListResponse of ${singular} resources.`) },
      }),
      endpoint("POST", `/${kind}`, {
        summary: `Provision a ${singular}`,
        description: effect,
        query: projectionQuery,
        body: scimResource,
        responses: { 201: scimJson(`The new ${singular} resource.`) },
      }),
      endpoint("GET", `/${kind}/:id`, {
        summary: `One ${singular}`,
        params,
        query: projectionQuery,
        responses: { 200: scimJson(`The ${singular} resource.`) },
      }),
      endpoint("PUT", `/${kind}/:id`, {
        summary: `Replace a ${singular}`,
        description: effect,
        params,
        query: projectionQuery,
        body: scimResource,
        responses: { 200: scimJson(`The changed ${singular} resource.`) },
      }),
      endpoint("PATCH", `/${kind}/:id`, {
        summary: `Change a ${singular}`,
        description: effect,
        params,
        query: projectionQuery,
        body: scimResource,
        responses: { 200: scimJson(`The changed ${singular} resource.`), 204: null },
      }),
      endpoint("DELETE", `/${kind}/:id`, {
        summary: `Deprovision a ${singular}`,
        description: effect,
        params,
        responses: { 204: null },
      }),
    );
  }
  return routes;
}

/** Sends a SCIM request to the plugin's address under /api/auth, with its method, headers, query and body. */
async function forward(request: Request): Promise<Response> {
  const auth = services().auth;
  if (!auth) throw new Error("core-platform: SCIM needs a console; one-off commands have none.");
  const source = new URL(request.url);
  const url = new URL(source.pathname.replace(/^.*\/api\/core-platform\/v1\/scim\/v2/, "/api/auth/scim/v2"), source);
  url.search = source.search;
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
  return auth.handler(
    new Request(url, { method: request.method, headers: request.headers, ...(body ? { body } : {}) }),
  );
}

export const scimRoutes = [
  ...tokenRoutes,
  { method: "*", path: "/scim/v2/*", routes: scimDescriptions, handle: forward },
];
