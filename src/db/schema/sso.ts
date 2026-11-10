/** Org domains and SSO connections (specs/003-authentication/data-model.md, research R11). */
import { sql } from "drizzle-orm";
import { boolean, check, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { corePlatform, createdAt, id, maxLengthCheck, moduleIdCheck, updatedAt } from "./columns";
import { orgs, users } from "./identity";

const DOMAIN_PATTERN = "^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$";

export const orgDomains = corePlatform.table(
  "org_domains",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    /** Unique across every org, so only one org can verify a domain (FR-014). */
    domain: text("domain").notNull().unique("org_domains_domain_unique"),
    /** The value of the DNS TXT record `_core-platform-verification.<domain>`. */
    verificationToken: text("verification_token").notNull(),
    /** NULL means not verified. */
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    /** People with this domain may sign in only through the org's identity provider (FR-016). */
    ssoRequired: boolean("sso_required").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    maxLengthCheck("org_domains_domain_length", t.domain, 253, 4),
    check("org_domains_domain_valid", sql`${t.domain} ~ ${sql.raw(`'${DOMAIN_PATTERN}'`)}`),
    maxLengthCheck("org_domains_verification_token_length", t.verificationToken, 200, 16),
    check("org_domains_sso_needs_verified", sql`not ${t.ssoRequired} or ${t.verifiedAt} is not null`),
  ],
);

/** The SSO plugin's `ssoProvider` model. Each provider belongs to one org. */
export const ssoProviders = corePlatform.table(
  "sso_providers",
  {
    id: id(),
    providerId: text("provider_id").notNull().unique("sso_providers_provider_id_unique"),
    /** The plugin's `organizationId`. */
    organizationId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    /** The OIDC issuer or SAML entity id. */
    issuer: text("issuer").notNull(),
    /** Comma-separated domains, each one of the org's org_domains (trigger in the sso-domains migration). */
    domain: text("domain").notNull(),
    /** JSON, as the plugin stores it. */
    oidcConfig: text("oidc_config"),
    samlConfig: text("saml_config"),
    /** Set by verifyOrgDomain() when all the provider's domains are verified. */
    domainVerified: boolean("domain_verified").notNull().default(false),
    /** The plugin's registrant. NULL for providers the CLI creates. */
    userId: uuid("user_id").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    moduleIdCheck("sso_providers_provider_id_valid", t.providerId),
    maxLengthCheck("sso_providers_issuer_length", t.issuer, 2000, 1),
    maxLengthCheck("sso_providers_domain_length", t.domain, 2000, 4),
    check("sso_providers_has_config", sql`num_nonnulls(${t.oidcConfig}, ${t.samlConfig}) >= 1`),
  ],
);
