/**
 * The org's email domains under /api/core-platform/v1/org/domains. Reading needs `platform:sso:read`, adding, verifying
 * and requiring single sign-on `platform:sso:manage`, and removing a domain or lifting the requirement
 * `platform:sso:remove`, which keeps working without a license where a product licenses the feature. The route that
 * requires single sign-on is there only while single sign-on is on.
 */
import "server-only";

import { z } from "zod";

import type { Access } from "../../authz/access";
import { addDomain, listDomains, removeDomain, verifyDomain } from "../domains";
import { RouteError } from "../route-error";
import { setSsoRequired } from "../sso/requirement";
import { type IdentityRoute, json, noContent, readJson, routeGroup } from "./route";

export const domainSchema = z.object({
  domain: z.string(),
  verifiedAt: z.string().nullable(),
  ssoRequired: z.boolean(),
  record: z.object({ name: z.string(), value: z.string() }),
});
export const domainListSchema = z.object({ items: z.array(domainSchema), next: z.null() });

const domainParams = z.object({ domain: z.string() });

/** The caller's org; `authorizeRequest` has already checked they act in one. */
export function orgOf(access: Access): string {
  const orgId = access.identity.orgId;
  if (!orgId) throw new RouteError("not_found");
  return orgId;
}

/** Whether a `sso-required` request lifts the requirement, which needs only `platform:sso:remove`. */
async function liftsRequirement(request: Request): Promise<boolean> {
  try {
    const body = (await request.clone().json()) as { required?: unknown };
    return body.required === false;
  } catch {
    return false;
  }
}

const DOMAIN_ROUTES: IdentityRoute[] = [
  {
    method: "GET",
    path: "/org/domains",
    action: "platform:sso:read",
    api: {
      summary: "List the org's email domains",
      auth: "any",
      responses: { 200: domainListSchema },
    },
    handle: async ({ access }) => json({ items: await listDomains(orgOf(access)), next: null }),
  },
  {
    method: "POST",
    path: "/org/domains",
    action: "platform:sso:manage",
    api: {
      summary: "Add an email domain",
      description: "Returns the DNS TXT record that proves the org owns it. A domain another org holds is `taken`.",
      auth: "any",
      body: z.object({ domain: z.string() }),
      responses: { 201: domainSchema },
      errors: ["invalid", "taken"],
    },
    handle: async ({ access, request }) => {
      const body = await readJson(request);
      return json(await addDomain(access, orgOf(access), body.domain), 201);
    },
  },
  {
    method: "POST",
    path: "/org/domains/:domain/verify",
    action: "platform:sso:manage",
    api: {
      summary: "Verify an email domain",
      description: "Checks the DNS TXT record now. `invalid`, with the record to create, while it isn't found.",
      auth: "any",
      params: domainParams,
      responses: { 200: domainSchema },
      errors: ["invalid", "not_found"],
    },
    handle: async ({ access, params }) => json(await verifyDomain(access, orgOf(access), params.domain)),
  },
  {
    method: "DELETE",
    path: "/org/domains/:domain",
    action: "platform:sso:remove",
    api: {
      summary: "Remove an email domain",
      description: "`lockout` while it requires single sign-on; `invalid` while a connection lists it.",
      auth: "any",
      params: domainParams,
      responses: { 204: null },
      errors: ["lockout", "invalid", "not_found"],
    },
    handle: async ({ access, params }) => {
      await removeDomain(access, orgOf(access), params.domain);
      return noContent();
    },
  },
];

const REQUIRE_SSO: IdentityRoute = {
  method: "PUT",
  path: "/org/domains/:domain/sso-required",
  action: async (request) => ((await liftsRequirement(request)) ? "platform:sso:remove" : "platform:sso:manage"),
  api: {
    summary: "Require single sign-on for a domain, or stop requiring it",
    description:
      "Requiring needs a verified domain with a connection that passes its test, and a session through one of the org's connections (`lockout` otherwise).",
    auth: "session",
    params: domainParams,
    body: z.object({ required: z.boolean() }),
    responses: { 204: null },
    errors: ["invalid", "lockout", "not_found"],
  },
  handle: async ({ access, params, request }) => {
    const body = await readJson(request);
    if (typeof body.required !== "boolean") throw new RouteError("invalid", "required must be true or false.");
    await setSsoRequired(access, orgOf(access), params.domain, body.required);
    return noContent();
  },
};

export const domainRoutes = (options: { sso: boolean }) =>
  routeGroup("/org/domains", options.sso ? [...DOMAIN_ROUTES, REQUIRE_SSO] : DOMAIN_ROUTES);
