/**
 * The security routes' description schemas (feature 008, research R8): what feature 007's routes accept and answer.
 * Responses match the server functions' return types; the OIDC client secret is accepted but never returned.
 */
import "server-only";

import { z } from "zod";

import type { ErrorCode } from "../api/errors";

const iso = z.iso.datetime({ offset: true });

/** For a list with a fixed small bound: every item, and no next page. */
const wholeListOf = <T extends z.ZodType>(item: T) => z.strictObject({ items: z.array(item), next: z.null() });

export const orgTenantSchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    slug: z.string(),
    edition: z.string(),
    createdAt: iso,
    owners: z.array(z.strictObject({ userId: z.uuid(), name: z.string(), email: z.string() })),
  })
  .meta({ id: "OrgTenant", description: "The org's details and its Org Owners." });

export const orgDomainSchema = z
  .strictObject({
    domain: z.string(),
    verifiedAt: iso.nullable().meta({ description: "When the DNS record was found; null until then." }),
    ssoRequired: z.boolean(),
    record: z
      .strictObject({ name: z.string(), value: z.string() })
      .meta({ description: "The DNS TXT record that proves the org owns the domain." }),
  })
  .meta({ id: "OrgDomain" });

export const orgDomainList = wholeListOf(orgDomainSchema);

export const ssoConnectionSchema = z
  .strictObject({
    id: z.string(),
    protocol: z.enum(["oidc", "saml"]),
    issuer: z.string(),
    domains: z.array(z.string()),
    clientId: z.string().nullable().meta({ description: "OIDC only. The client secret is never returned." }),
    base: z.string().meta({ description: "Send back unchanged with a change." }),
  })
  .meta({ id: "SsoConnection" });

export const ssoConnectionList = wholeListOf(ssoConnectionSchema).meta({
  id: "SsoConnectionList",
  description: "Every single sign-on connection in the org.",
});

export const ssoConnectionTestSchema = z
  .strictObject({
    ok: z.boolean().meta({ description: "Whether every check passed." }),
    checks: z.array(z.strictObject({ name: z.string(), ok: z.boolean(), message: z.string() })),
  })
  .meta({ id: "SsoConnectionTest" });

export const scimTokenSchema = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    prefix: z.string(),
    createdAt: iso,
    lastUsedAt: iso.nullable(),
    revokedAt: iso.nullable(),
  })
  .meta({ id: "ScimToken" });

export const scimTokenList = wholeListOf(scimTokenSchema);

export const createdScimTokenSchema = z
  .strictObject({
    id: z.uuid(),
    token: z.string().meta({ description: "The full SCIM token. It's shown only in this response." }),
    baseUrl: z.string().meta({ description: "The SCIM 2.0 base URL to give the identity provider." }),
  })
  .meta({ id: "ScimTokenCreated" });

// Request bodies, as the server functions take them.

const providerId = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,62}$/)
  .meta({ description: "Lowercase letters, numbers and hyphens, starting with a letter." });
const domains = z.array(z.string().max(253)).meta({ description: "Verified domains of this org." });
const oidcConfig = z.object({
  issuer: z.string(),
  clientId: z.string(),
  clientSecret: z.string(),
  discoveryEndpoint: z.string().optional().meta({ description: "Defaults to the issuer's well-known address." }),
});
const samlConfig = z.object({
  metadata: z.string().meta({ description: "The identity provider's SAML metadata XML." }),
});

export const addSsoConnectionBody = z.discriminatedUnion("kind", [
  z.object({ id: providerId, domains, kind: z.literal("oidc"), config: oidcConfig }),
  z.object({ id: providerId, domains, kind: z.literal("saml"), config: samlConfig }),
]);

export const updateSsoConnectionBody = z.discriminatedUnion("kind", [
  z.object({
    domains,
    base: z.string(),
    kind: z.literal("oidc"),
    config: oidcConfig.extend({
      clientSecret: z.string().optional().meta({ description: "Omitted or empty keeps the stored secret." }),
    }),
  }),
  z.object({ domains, base: z.string(), kind: z.literal("saml"), config: samlConfig }),
]);

export const domainBody = z.object({ domain: z.string().max(253).meta({ description: "Such as example.com." }) });
export const ssoRequiredBody = z.object({ required: z.boolean() });
export const scimTokenBody = z.object({ name: z.string().min(1).max(200) });

export const domainParams = z.object({ domain: z.string().meta({ description: "The domain, URL-encoded." }) });
export const idParams = z.object({ id: z.string() });
export const scimTokenParams = z.object({ id: z.uuid() });

export const READ_ERRORS: ErrorCode[] = ["not_found"];
export const CHANGE_ERRORS: ErrorCode[] = ["not_found", "invalid", "forbidden_origin", "org_changed"];
