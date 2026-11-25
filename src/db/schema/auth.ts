/**
 * Better Auth's tables (specs/003-authentication/data-model.md). Property names are the field names Better Auth
 * expects, and column names are explicit snake_case (research R2). tests/unit/auth-schema.test.ts compares them with
 * Better Auth's own schema, so an upgrade that adds a required field fails the build.
 */
import { bigint, index, integer, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

import { newId } from "../ids";
import { corePlatform, createdAt, id, seal, updatedAt } from "./columns";
import { orgs, users } from "./identity";

export const sessions = corePlatform.table(
  "sessions",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** A random value, sent to the browser in a signed cookie. */
    token: text("token").notNull().unique("sessions_token_unique"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    /** The current org. Set only for an active member (FR-012), and cleared when that access ends (FR-007). */
    activeOrgId: uuid("active_org_id").references(() => orgs.id),
    /** The SSO provider whose callback created the session, if any (FR-018). */
    ssoProviderId: text("sso_provider_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)],
);

export const accounts = corePlatform.table(
  "accounts",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The identity provider's id for the person, or the user id for a password. */
    accountId: text("account_id").notNull(),
    /** "credential" for a password, or the provider's id. */
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    /** A scrypt hash, never a password (FR-003). */
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [
    unique("accounts_provider_account_unique").on(t.providerId, t.accountId),
    index("accounts_user_id_idx").on(t.userId),
  ],
);

/**
 * Pending email verifications, password resets and email changes, and SSO request state. The id is text, because the
 * SSO plugin keys SAML requests by the request's own id, which isn't a UUID.
 */
export const verifications = corePlatform.table(
  "verifications",
  {
    id: text("id").primaryKey().$defaultFn(newId),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** The record's seal (src/server/trust/seal.ts). */
    seal: seal(),
  },
  (t) => [index("verifications_identifier_idx").on(t.identifier)],
);

/** Token-signing keys. Private keys are encrypted with the auth secret, and only public keys are published (FR-026). */
export const jwks = corePlatform.table("jwks", {
  id: id(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  alg: text("alg"),
  crv: text("crv"),
  createdAt: createdAt(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  /** The record's seal (src/server/trust/seal.ts). */
  seal: seal(),
});

/** Better Auth's per-source rate limits, kept in the database so they hold across instances (research R9). */
export const rateLimits = corePlatform.table("rate_limits", {
  id: id(),
  key: text("key").notNull().unique("rate_limits_key_unique"),
  count: integer("count").notNull(),
  /** Milliseconds since the epoch, as Better Auth stores it. */
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

/** Failed sign-ins per account, for SC-009. Keyed by an HMAC of the lowercased email, so it holds no addresses. */
export const signInFailures = corePlatform.table("sign_in_failures", {
  accountKey: text("account_key").primaryKey(),
  failures: integer("failures").notNull().default(0),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
});
