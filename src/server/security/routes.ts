/**
 * The security screens' HTTP routes (feature 007, contracts/http.md), on feature 003's apiHandler under /org, like
 * feature 005's. Every one needs a caller in the current org, refuses cross-site requests and answers not found
 * without the action (the functions authorize first). Each carries its API description (feature 008, research R8).
 */
import "server-only";

import type { RouteApi } from "../api/describe";
import { wholeList } from "../api/paging";
import type { AuthzRoute } from "../authz/internals";
import type { DirectoryInternals } from "../directory/internals";
import { json, noContent, orgRoute, readJson } from "../directory/route-helpers";
import {
  addSsoConnectionBody,
  CHANGE_ERRORS,
  createdScimTokenSchema,
  domainBody,
  domainParams,
  idParams,
  orgDomainList,
  orgDomainSchema,
  orgTenantSchema,
  READ_ERRORS,
  scimTokenBody,
  scimTokenList,
  scimTokenParams,
  ssoConnectionList,
  ssoConnectionTestSchema,
  ssoRequiredBody,
  updateSsoConnectionBody,
} from "./api-schemas";
import { addDomain, listDomainsForSso, listOrgDomains, removeDomain, verifyDomain } from "./domains";
import { createScimConnection, listScimConnections, revokeScimConnection } from "./scim";
import {
  addSsoConnection,
  listSsoConnections,
  removeSsoConnection,
  setDomainSsoRequired,
  testSsoConnection,
  updateSsoConnection,
} from "./sso";
import { orgTenant } from "./tenant";

const decoded = (value: string | undefined) => decodeURIComponent(value ?? "");

/** Every route here is in the security group, whichever group serves it. */
const security = (api: Omit<RouteApi, "tags" | "auth">): RouteApi => ({ tags: ["security"], auth: "any", ...api });

export function securityRoutes(internals: DirectoryInternals): AuthzRoute[] {
  return [
    orgRoute(
      internals,
      "GET",
      "/org/tenant",
      async ({ access }) => json(await orgTenant(access)),
      security({
        summary: "The org's details and Org Owners",
        responses: { 200: orgTenantSchema },
        errors: READ_ERRORS,
      }),
    ),
    orgRoute(
      internals,
      "GET",
      "/org/domains",
      async ({ access }) => json(wholeList(await listOrgDomains(access))),
      security({
        summary: "The org's email domains, with the DNS record that verifies each",
        responses: { 200: orgDomainList },
        errors: READ_ERRORS,
      }),
    ),
    orgRoute(
      internals,
      "POST",
      "/org/domains",
      async ({ access, request }) => {
        const body = (await readJson(request)) as { domain?: string };
        return json(await addDomain(access, { domain: String(body.domain ?? "") }), 201);
      },
      security({
        summary: "Add an email domain. It's unverified until its DNS record is found",
        body: domainBody,
        responses: { 201: orgDomainSchema },
        errors: [...CHANGE_ERRORS, "taken"],
      }),
    ),
    orgRoute(
      internals,
      "POST",
      "/org/domains/:domain/verify",
      async ({ access, params }) => json(await verifyDomain(access, { domain: decoded(params.domain) })),
      security({
        summary: "Check a domain's DNS record now. Not found yet is invalid, with the record to create",
        params: domainParams,
        responses: { 200: orgDomainSchema },
        errors: CHANGE_ERRORS,
      }),
    ),
    orgRoute(
      internals,
      "DELETE",
      "/org/domains/:domain",
      async ({ access, params }) => {
        await removeDomain(access, { domain: decoded(params.domain) });
        return noContent();
      },
      security({
        summary: "Remove a domain no single sign-on connection uses and that doesn't require single sign-on",
        params: domainParams,
        responses: { 204: null },
        errors: [...CHANGE_ERRORS, "lockout"],
      }),
    ),
    orgRoute(
      internals,
      "PUT",
      "/org/domains/:domain/sso-required",
      async ({ access, params, request }) => {
        const body = (await readJson(request)) as { required?: unknown };
        await setDomainSsoRequired(access, { domain: decoded(params.domain), required: body.required === true });
        return noContent();
      },
      security({
        summary: "Require single sign-on for a verified domain, or stop requiring it",
        description:
          "Requiring it tests every connection the domain uses first, and is refused when there's none or one fails, or when you didn't sign in through the org's identity provider.",
        params: domainParams,
        body: ssoRequiredBody,
        responses: { 204: null },
        errors: [...CHANGE_ERRORS, "lockout"],
      }),
    ),
    orgRoute(
      internals,
      "GET",
      "/org/sso/domains",
      async ({ access }) => json(wholeList(await listDomainsForSso(access))),
      security({
        summary: "The org's domains, read-only, for the single sign-on screen",
        responses: { 200: orgDomainList },
        errors: READ_ERRORS,
      }),
    ),
    orgRoute(
      internals,
      "GET",
      "/org/sso/providers",
      async ({ access }) => json(wholeList(await listSsoConnections(access))),
      security({
        summary: "The org's single sign-on connections",
        responses: { 200: ssoConnectionList },
        errors: READ_ERRORS,
      }),
    ),
    orgRoute(
      internals,
      "POST",
      "/org/sso/providers",
      async ({ access, request }) =>
        json(wholeList(await addSsoConnection(access, (await readJson(request)) as never)), 201),
      security({
        summary: "Connect an OIDC or SAML identity provider for verified domains. Answers every connection",
        body: addSsoConnectionBody,
        responses: { 201: ssoConnectionList },
        errors: [...CHANGE_ERRORS, "taken"],
      }),
    ),
    orgRoute(
      internals,
      "PUT",
      "/org/sso/providers/:id",
      async ({ access, params, request }) =>
        json(
          wholeList(
            await updateSsoConnection(access, { ...((await readJson(request)) as object), id: params.id } as never),
          ),
        ),
      security({
        summary: "Change a single sign-on connection in place. Answers every connection",
        params: idParams,
        body: updateSsoConnectionBody,
        responses: { 200: ssoConnectionList },
        errors: [...CHANGE_ERRORS, "stale", "lockout"],
      }),
    ),
    orgRoute(
      internals,
      "DELETE",
      "/org/sso/providers/:id",
      async ({ access, params }) => {
        await removeSsoConnection(access, { id: params.id ?? "" });
        return noContent();
      },
      security({
        summary: "Remove a single sign-on connection, unless it's the only one for a domain that requires it",
        params: idParams,
        responses: { 204: null },
        errors: [...CHANGE_ERRORS, "lockout"],
      }),
    ),
    orgRoute(
      internals,
      "POST",
      "/org/sso/providers/:id/test",
      async ({ access, params }) => json(await testSsoConnection(access, { id: params.id ?? "" })),
      security({
        summary: "Test a single sign-on connection now. Nothing is stored",
        params: idParams,
        responses: { 200: ssoConnectionTestSchema },
        errors: ["not_found", "forbidden_origin", "org_changed"],
      }),
    ),
    orgRoute(
      internals,
      "GET",
      "/org/scim/tokens",
      async ({ access }) => json(wholeList(await listScimConnections(access))),
      security({
        summary: "The org's SCIM tokens, by prefix",
        responses: { 200: scimTokenList },
        errors: READ_ERRORS,
      }),
    ),
    orgRoute(
      internals,
      "POST",
      "/org/scim/tokens",
      async ({ access, request }) => {
        const body = (await readJson(request)) as { name?: string };
        return json(await createScimConnection(access, { name: String(body.name ?? "") }), 201);
      },
      security({
        summary: "Create a SCIM token. The token is in this response only",
        body: scimTokenBody,
        responses: { 201: createdScimTokenSchema },
        errors: CHANGE_ERRORS,
      }),
    ),
    orgRoute(
      internals,
      "DELETE",
      "/org/scim/tokens/:id",
      async ({ access, params }) => {
        await revokeScimConnection(access, { id: params.id ?? "" });
        return noContent();
      },
      security({
        summary: "Revoke a SCIM token: it's refused from the next request",
        params: scimTokenParams,
        responses: { 204: null },
        errors: CHANGE_ERRORS,
      }),
    ),
  ];
}
