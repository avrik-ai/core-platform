/**
 * Sign-in requirements (feature 012, specs/012-editions-extension-points/data-model.md, research R5): a domain whose
 * people must sign in through a provider. core-platform keeps them itself, so they keep refusing password sign-in,
 * password reset and social sign-in for the domain even when no extension provides the provider any more (FR-012).
 * Only an installation operator can lift one then (FR-012a).
 */
import { sql } from "drizzle-orm";
import { check, index, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { corePlatform, id, maxLengthCheck, seal } from "./columns";
import { orgs, users } from "./identity";

/** A lower-case domain name, such as `example.com`. */
export const DOMAIN_PATTERN = "^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$";

export const signInRequirements = corePlatform.table(
  "sign_in_requirements",
  {
    id: id(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    /** Unique across every org: one org per domain. Lower case. */
    domain: text("domain").notNull().unique("sign_in_requirements_domain_unique"),
    /** The provider id an extension declared, such as "sso". */
    provider: text("provider").notNull(),
    /** Null when set by the migration or an operator. */
    setBy: uuid("set_by").references(() => users.id, { onDelete: "set null" }),
    setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    maxLengthCheck("sign_in_requirements_domain_length", t.domain, 253, 4),
    check("sign_in_requirements_domain_valid", sql`${t.domain} ~ ${sql.raw(`'${DOMAIN_PATTERN}'`)}`),
    check("sign_in_requirements_provider_valid", sql`${t.provider} ~ '^[a-z0-9-]{1,63}$'`),
    index("sign_in_requirements_org_idx").on(t.orgId),
  ],
);
