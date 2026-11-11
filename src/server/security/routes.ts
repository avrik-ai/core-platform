/**
 * The security screens' HTTP routes (feature 007, contracts/http.md), on feature 003's apiHandler under /org, like
 * feature 005's. Every one needs a session in the current org, refuses cross-site requests and answers not found
 * without the action (the functions authorize first).
 */
import "server-only";

import type { AuthzRoute } from "../authz/internals";
import type { DirectoryInternals } from "../directory/internals";
import { json, noContent, orgRoute, readJson } from "../directory/route-helpers";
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

export function securityRoutes(internals: DirectoryInternals): AuthzRoute[] {
  return [
    orgRoute(internals, "GET", "/org/tenant", async ({ access }) => json(await orgTenant(access))),
    orgRoute(internals, "GET", "/org/domains", async ({ access }) => json({ items: await listOrgDomains(access) })),
    orgRoute(internals, "POST", "/org/domains", async ({ access, request }) => {
      const body = (await readJson(request)) as { domain?: string };
      return json(await addDomain(access, { domain: String(body.domain ?? "") }), 201);
    }),
    orgRoute(internals, "POST", "/org/domains/:domain/verify", async ({ access, params }) =>
      json(await verifyDomain(access, { domain: decoded(params.domain) })),
    ),
    orgRoute(internals, "DELETE", "/org/domains/:domain", async ({ access, params }) => {
      await removeDomain(access, { domain: decoded(params.domain) });
      return noContent();
    }),
    orgRoute(internals, "PUT", "/org/domains/:domain/sso-required", async ({ access, params, request }) => {
      const body = (await readJson(request)) as { required?: unknown };
      await setDomainSsoRequired(access, { domain: decoded(params.domain), required: body.required === true });
      return noContent();
    }),
    orgRoute(internals, "GET", "/org/sso/domains", async ({ access }) =>
      json({ items: await listDomainsForSso(access) }),
    ),
    orgRoute(internals, "GET", "/org/sso/providers", async ({ access }) =>
      json({ items: await listSsoConnections(access) }),
    ),
    orgRoute(internals, "POST", "/org/sso/providers", async ({ access, request }) =>
      json({ items: await addSsoConnection(access, (await readJson(request)) as never) }, 201),
    ),
    orgRoute(internals, "PUT", "/org/sso/providers/:id", async ({ access, params, request }) =>
      json({
        items: await updateSsoConnection(access, { ...((await readJson(request)) as object), id: params.id } as never),
      }),
    ),
    orgRoute(internals, "DELETE", "/org/sso/providers/:id", async ({ access, params }) => {
      await removeSsoConnection(access, { id: params.id ?? "" });
      return noContent();
    }),
    orgRoute(internals, "POST", "/org/sso/providers/:id/test", async ({ access, params }) =>
      json(await testSsoConnection(access, { id: params.id ?? "" })),
    ),
    orgRoute(internals, "GET", "/org/scim/tokens", async ({ access }) =>
      json({ items: await listScimConnections(access) }),
    ),
    orgRoute(internals, "POST", "/org/scim/tokens", async ({ access, request }) => {
      const body = (await readJson(request)) as { name?: string };
      return json(await createScimConnection(access, { name: String(body.name ?? "") }), 201);
    }),
    orgRoute(internals, "DELETE", "/org/scim/tokens/:id", async ({ access, params }) => {
      await revokeScimConnection(access, { id: params.id ?? "" });
      return noContent();
    }),
  ];
}
