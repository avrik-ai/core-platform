/**
 * Email domains and single sign-on connections (docs/identity-providers.md). Both stay empty until an admin adds one,
 * whether or not the console includes `identityProviders()`.
 */
import { sql } from "drizzle-orm";
import { boolean, check, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { corePlatform, createdAt, id, maxLengthCheck, seal, updatedAt } from "./columns";
import { orgs, users } from "./identity";
import { DOMAIN_PATTERN } from "./sign-in-requirements";

/** A connection's id, as its callback addresses hold it. */
export const PROVIDER_ID_PATTERN = "^[a-z][a-z0-9-]{0,62}$";

export const orgDomains = corePlatform.table(
  "org_domains",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    /**
     * One org can hold a domain: unique across the installation once verified. Any org may claim one that nobody has
     * verified, so a claim that's never proven doesn't keep the domain from its owner.
     */
    domain: text("domain").notNull(),
    /** The TXT record `_core-platform-verification.<domain>` holds `core-platform-verification=<token>`. */
    verificationToken: text("verification_token").notNull(),
    /** Null until verified. Whether the domain requires single sign-on is in `sign_in_requirements`. */
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    unique("org_domains_org_domain_unique").on(t.orgId, t.domain),
    uniqueIndex("org_domains_domain_verified_unique").on(t.domain).where(sql`${t.verifiedAt} is not null`),
    maxLengthCheck("org_domains_domain_length", t.domain, 253, 4),
    check("org_domains_domain_valid", sql`${t.domain} ~ ${sql.raw(`'${DOMAIN_PATTERN}'`)}`),
    maxLengthCheck("org_domains_verification_token_length", t.verificationToken, 200, 16),
  ],
);

/** `@better-auth/sso`'s `ssoProvider` model. Each connection belongs to one org. */
export const ssoProviders = corePlatform.table(
  "sso_providers",
  {
    id: id(),
    /** In the callback paths: `/api/auth/sso/callback/{providerId}` and the SAML ACS. */
    providerId: text("provider_id").notNull().unique("sso_providers_provider_id_unique"),
    /** The plugin's `organizationId`. */
    organizationId: uuid("org_id")
      .notNull()
      .references(() => orgs.id),
    /** The OIDC issuer or SAML entity id. */
    issuer: text("issuer").notNull(),
    /** Comma-separated domains, each one of the org's `org_domains` (the `check_sso_provider_domains` trigger). */
    domain: text("domain").notNull(),
    /** JSON, as the plugin stores it, with `clientSecret` encrypted. */
    oidcConfig: text("oidc_config"),
    /** JSON, as the plugin stores it. It holds no secret. */
    samlConfig: text("saml_config"),
    /** True only when every listed domain is verified. */
    domainVerified: boolean("domain_verified").notNull().default(false),
    /** Who added it. */
    userId: uuid("user_id").references(() => users.id),
    createdAt: createdAt(),
    /** The optimistic-concurrency `base` for edits. */
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    check("sso_providers_provider_id_valid", sql`${t.providerId} ~ ${sql.raw(`'${PROVIDER_ID_PATTERN}'`)}`),
    maxLengthCheck("sso_providers_issuer_length", t.issuer, 2000, 1),
    maxLengthCheck("sso_providers_domain_length", t.domain, 2000, 4),
    check("sso_providers_has_config", sql`num_nonnulls(${t.oidcConfig}, ${t.samlConfig}) >= 1`),
  ],
);
