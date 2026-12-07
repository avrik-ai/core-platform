/**
 * The org's single sign-on connections under /api/core-platform/v1/org/sso. Reading and testing need
 * `platform:sso:read`, adding and changing `platform:sso:manage`, and removing `platform:sso:remove`. Client secrets are
 * accepted but never returned.
 */
import "server-only";

import { z } from "zod";

import { listDomains } from "../domains";
import { addConnection, listConnections, removeConnection, testConnection, updateConnection } from "../sso/connections";
import { domainListSchema, orgOf } from "./domains";
import { json, noContent, readJson, routeGroup } from "./route";

const connectionSchema = z.object({
  id: z.string(),
  protocol: z.enum(["oidc", "saml"]),
  issuer: z.string(),
  domains: z.array(z.string()),
  clientId: z.string().nullable(),
  base: z.string(),
  secretUnreadable: z.boolean(),
});
const connectionListSchema = z.object({ items: z.array(connectionSchema) });
const oidcConfig = z.object({
  issuer: z.string(),
  clientId: z.string(),
  clientSecret: z.string(),
  discoveryEndpoint: z.string().optional(),
});
const samlConfig = z.object({ metadata: z.string() });
const addBody = z.discriminatedUnion("kind", [
  z.object({ id: z.string(), domains: z.array(z.string()), kind: z.literal("oidc"), config: oidcConfig }),
  z.object({ id: z.string(), domains: z.array(z.string()), kind: z.literal("saml"), config: samlConfig }),
]);
const updateBody = z.discriminatedUnion("kind", [
  z.object({
    domains: z.array(z.string()),
    base: z.string(),
    kind: z.literal("oidc"),
    config: oidcConfig.extend({ clientSecret: z.string().optional() }),
  }),
  z.object({ domains: z.array(z.string()), base: z.string(), kind: z.literal("saml"), config: samlConfig }),
]);
const idParams = z.object({ id: z.string() });
const testSchema = z.object({
  ok: z.boolean(),
  checks: z.array(z.object({ name: z.string(), ok: z.boolean(), message: z.string() })),
});

export const ssoRoutes = routeGroup("/org/sso", [
  {
    method: "GET",
    path: "/org/sso/providers",
    action: "platform:sso:read",
    api: {
      summary: "List the org's single sign-on connections",
      auth: "any",
      responses: { 200: connectionListSchema },
    },
    handle: async ({ access }) => json({ items: await listConnections(orgOf(access)) }),
  },
  {
    method: "POST",
    path: "/org/sso/providers",
    action: "platform:sso:manage",
    api: {
      summary: "Add a single sign-on connection",
      description: "OIDC reads the issuer's discovery document now; SAML reads the identity provider's metadata.",
      auth: "any",
      body: addBody,
      responses: { 201: connectionListSchema },
      errors: ["invalid", "taken"],
    },
    handle: async ({ access, request }) =>
      json({ items: await addConnection(access, orgOf(access), await readJson(request)) }, 201),
  },
  {
    method: "PUT",
    path: "/org/sso/providers/:id",
    action: "platform:sso:manage",
    api: {
      summary: "Change a single sign-on connection",
      description:
        "Send `base` as it was read; `stale` when it changed since. An omitted client secret keeps the stored one.",
      auth: "any",
      params: idParams,
      body: updateBody,
      responses: { 200: connectionListSchema },
      errors: ["stale", "lockout", "invalid", "not_found"],
    },
    handle: async ({ access, params, request }) =>
      json({ items: await updateConnection(access, orgOf(access), params.id ?? "", await readJson(request)) }),
  },
  {
    method: "DELETE",
    path: "/org/sso/providers/:id",
    action: "platform:sso:remove",
    api: {
      summary: "Remove a single sign-on connection",
      description: "`lockout` when it's the only connection for a domain that requires single sign-on.",
      auth: "any",
      params: idParams,
      responses: { 204: null },
      errors: ["lockout", "not_found"],
    },
    handle: async ({ access, params }) => {
      await removeConnection(access, orgOf(access), params.id ?? "");
      return noContent();
    },
  },
  {
    method: "POST",
    path: "/org/sso/providers/:id/test",
    action: "platform:sso:read",
    api: {
      summary: "Test a single sign-on connection",
      description:
        "Checks what can be checked without signing in: OIDC discovery, issuer and keys; SAML metadata and certificate.",
      auth: "any",
      params: idParams,
      responses: { 200: testSchema },
      errors: ["not_found"],
    },
    handle: async ({ access, params }) => json(await testConnection(orgOf(access), params.id ?? "")),
  },
  {
    method: "GET",
    path: "/org/sso/domains",
    action: "platform:sso:read",
    api: { summary: "List the org's email domains, read-only", auth: "any", responses: { 200: domainListSchema } },
    handle: async ({ access }) => json({ items: await listDomains(orgOf(access)), next: null }),
  },
]);
