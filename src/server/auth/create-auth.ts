/**
 * createCorePlatformAuth: Better Auth configured for core-platform (contracts/server-auth.md, research R2 to R21).
 * Better Auth reads and writes feature 002's `core_platform` tables through Drizzle; its CLI's `migrate` is never used.
 */
import "server-only";

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { eq, sql } from "drizzle-orm";

import { newId } from "../../db/ids";
import type { CorePlatformDatabase } from "../../db/migrate";
import { sessions } from "../../db/schema/auth";
import { users } from "../../db/schema/identity";
import { errorResponse, RateLimitedError } from "../api/errors";
import { registerOpenApiRoute } from "../api/openapi-route";
import type { Extension } from "../extensions/types";
import { describeError } from "../shared/log-error";
import { trustedDatabase } from "../trust/database";
import { accountParts } from "./accounts";
import { auditParts } from "./auth-audit";
import type { BrandEmailOptions } from "./emails";
import type { RouteHandler } from "./internals";
import { AUTH_SCHEMA, type AuthEnvironment, type AuthParts, type BetterAuthInstance, registerAuth } from "./internals";
import { limitParts } from "./limits";
import { linkParts } from "./links";
import type { Mailer } from "./mailer";
import { orgParts } from "./orgs";
import { hashKeyedPassword } from "./password-hash";
import { passwordParts } from "./passwords";
import { publishedSecretProblem } from "./published-secrets";
import { requirementParts } from "./requirement-parts";
import { sessionExpired } from "./session-limits";
import { resolveSignIn, type SignInOptions, type SocialProvidersOptions } from "./sign-in-methods";
import { socialParts } from "./social";
import { tokenParts } from "./tokens";
import { trustParts } from "./trust-checks";

export type CorePlatformAuthOptions = {
  /** From @avrik-ai/core-platform/db. */
  db: CorePlatformDatabase;
  /** The installation's URL, such as https://console.example.com. Also the token issuer (FR-027). */
  baseURL: string;
  /** At least 32 random characters. Signs cookies and encrypts signing keys. */
  secret: string;
  mailer: Mailer;
  brand?: BrandEmailOptions;
  /** Off by default, so only invited or provisioned people get accounts (FR-004). */
  selfSignUp?: boolean;
  /** Each provider's credentials. A provider is offered only when `signIn.methods` includes it, or none are chosen. */
  socialProviders?: SocialProvidersOptions;
  /**
   * Which ways of signing in to offer (docs/auth.md). Without `methods`, email and every provider in `socialProviders`.
   * A chosen provider without credentials, or no method at all, throws SignInConfigError.
   */
  signIn?: SignInOptions;
  /** Defaults 8 and 24 hours (FR-006). */
  session?: { idleHours?: number; maxHours?: number };
  /** Origins allowed to call the browser endpoints, besides baseURL's own (FR-032). */
  trustedOrigins?: string[];
  /** Where the product mounts the screens. Defaults "/sign-in", "/choose-org" and "/no-org". */
  pages?: { signIn?: string; chooseOrg?: string; noOrg?: string; verifyEmail?: string };
  /**
   * How to find the client's address for per-source rate limits. By default the single address in X-Forwarded-For is
   * trusted, so behind a proxy, name the header it sets or the proxies to trust (docs/auth.md).
   */
  ipAddress?: { headers?: string[]; trustedProxies?: string[] };
  /**
   * Keeps work that finishes after the response alive, such as `waitUntil` on a serverless platform. Reset and
   * verification emails are sent this way, so an answer takes the same time whether or not the address is
   * registered. Not needed on a long-running server.
   */
  background?: (work: Promise<unknown>) => void;
  /**
   * Feature 012: extensions, from defineExtension. createConsole passes its own; pass them here only when using auth
   * without the console shell, such as in tests.
   */
  extensions?: readonly Extension[];
};

type RouteHandlers = Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", RouteHandler>;

export type CorePlatformAuth = {
  /** For the browser. Mount at app/api/auth/[...all]/route.ts: export const { GET, POST } = auth.handler */
  handler: RouteHandlers;
  /** For non-UI clients: token exchange, JWKS and SCIM. Mount at app/api/core-platform/v1/[...path]/route.ts */
  apiHandler: RouteHandlers;
  /** The underlying Better Auth instance, for advanced use. Its shape follows Better Auth's semver. */
  betterAuth: unknown;
};

const HOUR = 60 * 60;

function routeHandlers(handle: RouteHandler): RouteHandlers {
  return { GET: handle, POST: handle, PUT: handle, PATCH: handle, DELETE: handle };
}

/** Fills a missing name from the email, since every platform user needs one (research R7). */
export function nameForUser(name: unknown, email: string): string {
  const cleaned = (typeof name === "string" ? name : "")
    .replaceAll(/\p{Cc}/gu, "")
    .trim()
    .slice(0, 200)
    .trim();
  if (cleaned) return cleaned;
  const local =
    email
      .split("@")[0]
      ?.replaceAll(/\p{Cc}/gu, "")
      .trim() ?? "";
  return local.slice(0, 200) || "User";
}

function validate(options: CorePlatformAuthOptions) {
  if (!options.secret || options.secret.length < 32) {
    throw new Error("createCorePlatformAuth: `secret` must be at least 32 characters.");
  }
  const published = publishedSecretProblem(options.secret);
  if (published) throw new Error(`createCorePlatformAuth: ${published}`);
  const url = new URL(options.baseURL);
  if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    throw new Error("createCorePlatformAuth: `baseURL` must use https outside local development (FR-032).");
  }
}

/** The routes that sign in, sign up or reset with a password, refused when email isn't a sign-in method. */
const PASSWORD_PATHS = new Set([
  "/sign-in/email",
  "/sign-up/email",
  "/request-password-reset",
  "/reset-password",
  "/change-password",
]);

/** The parts every installation has. Later features and stories add theirs in buildParts. */
function buildParts(environment: AuthEnvironment): AuthParts {
  const parts: AuthParts = {
    before: [],
    beforeLast: [],
    after: [],
    options: [],
    databaseHooks: {
      userCreateBefore: [],
      userCreateAfter: [],
      userUpdateBefore: [],
      sessionCreateBefore: [],
      sessionCreateAfter: [],
    },
    apiRoutes: [],
    signUpChecks: [],
    providerSignUpChecks: [],
    orgEntryChecks: [],
    ssoUrlFor: async () => null,
    credentialResolvers: [],
  };

  // With email off, every password route answers as if it didn't exist, for every address. First, so no other hook,
  // such as the one for removed people, answers differently for some addresses (docs/auth.md).
  if (!environment.signInMethods.includes("email")) {
    parts.before.push(async (ctx) => {
      if (PASSWORD_PATHS.has(ctx.path)) {
        throw new APIError("NOT_FOUND", { code: "NOT_FOUND", message: "Not found." });
      }
    });
  }

  // Session limits run before every endpoint, so an expired session is gone before Better Auth refreshes it.
  parts.before.push(async (ctx) => {
    const token = await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret);
    if (!token) return;
    const [row] = await environment.db
      .select({ id: sessions.id, createdAt: sessions.createdAt, expiresAt: sessions.expiresAt })
      .from(sessions)
      .where(eq(sessions.token, token));
    if (row && sessionExpired(row, environment.limits, new Date())) {
      await environment.db.delete(sessions).where(eq(sessions.id, row.id));
    }
  });

  parts.databaseHooks.userCreateBefore.push(async (user) => ({
    ...user,
    name: nameForUser(user.name, String(user.email ?? "")),
  }));

  // Sessions slide forward with activity, which is how the idle limit is measured (session-limits.ts). Better Auth
  // gives a sign-in with `rememberMe: false` a fixed day-long session that never slides, which the idle limit would
  // misread, so the setting isn't a client's to choose.
  parts.before.push(async (ctx) => {
    if (ctx.path?.startsWith("/sign-in/") && ctx.body && "rememberMe" in ctx.body) {
      // Set, not removed: Better Auth merges a hook's body into the request's, so a removed field would stay.
      return { context: { body: { ...ctx.body, rememberMe: true } } };
    }
  });

  // A name is optional at sign-up; the hook above fills it in (research R7).
  parts.before.push(async (ctx) => {
    if (ctx.path === "/sign-up/email" && typeof ctx.body?.name !== "string") {
      return { context: { body: { ...ctx.body, name: "" } } };
    }
  });

  // Removed and suspended people can't sign in (FR-007, spec edge case). They get the same answer as a wrong
  // password, and no session is created for them by any other route either.
  parts.before.push(async (ctx) => {
    if (ctx.path !== "/sign-in/email" || typeof ctx.body?.email !== "string") return;
    const [user] = await environment.db
      .select({ status: users.status, removedAt: users.removedAt })
      .from(users)
      .where(sql`lower(${users.email}) = ${ctx.body.email.trim().toLowerCase()}`);
    if (user && (user.removedAt || user.status !== "active")) {
      // As much work as checking a password, so the answer takes as long as it does for anyone else.
      if (typeof ctx.body.password === "string") await hashKeyedPassword(environment.db, ctx.body.password);
      throw new APIError("UNAUTHORIZED", { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });
    }
  });
  parts.databaseHooks.sessionCreateBefore.push(async (session) => {
    const [user] = await environment.db
      .select({ status: users.status, removedAt: users.removedAt })
      .from(users)
      .where(eq(users.id, String(session.userId)));
    // A user our connection can't see yet is being created in this transaction, so can't be removed.
    if (!user) return session;
    return user.removedAt || user.status !== "active" ? false : session;
  });

  // US1: passwords, links, limits and audit.
  accountParts(environment, parts);
  // Before the links, which are used up when checked: a password that's refused mustn't cost the person their link.
  passwordParts(parts);
  linkParts(environment, parts);
  limitParts(environment, parts);
  auditParts(environment, parts);

  // Feature 012: sign-in requirements, then the extensions' sign-in providers, before social sign-in's email check,
  // since a provider vouches for the email (research R4, R5).
  requirementParts(environment, parts);
  providerParts(environment, parts);

  // US2: social sign-in.
  socialParts(environment, parts);

  // US3: several orgs.
  orgParts(environment, parts);

  // US4: short-lived tokens, and API keys and personal tokens in authenticateRequest.
  tokenParts(environment, parts);
  // Identity records are checked against their seals before they sign anyone in (docs/security.md).
  trustParts(environment, parts);

  return parts;
}

/** A copy of a request's parsed body or query. One that can't be copied, such as a form's files, is passed as it is. */
function copyOf<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

/**
 * The extensions' sign-in providers (feature 012, research R4): their Better Auth plugins and callbacks, and hooks that
 * can only refuse. Their session hooks run inside core's requirement check (requirements.ts), so none can skip it.
 */
function providerParts(environment: AuthEnvironment, parts: AuthParts) {
  for (const provider of environment.extensions.flatMap((extension) => extension.signIn.providers)) {
    if (provider.plugins?.length || provider.disabledPaths?.length) {
      parts.options.push({ plugins: provider.plugins ?? [], disabledPaths: provider.disabledPaths ?? [] });
    }
    // Checked by defineExtension: they can't change the limits of core's own paths.
    if (provider.rateLimits) parts.options.push({ rateLimit: { customRules: { ...provider.rateLimits } } });
    for (const hook of provider.before ?? []) {
      // A provider's request hook may refuse by throwing. What it returns is dropped, and it's given copies of the
      // body and query, so it doesn't change the request core's own hooks and Better Auth then handle.
      parts.before.push(async (ctx) => {
        await hook({ ...ctx, body: copyOf(ctx.body), query: copyOf(ctx.query) } as typeof ctx);
      });
    }
    const userCreate = provider.userCreate;
    if (userCreate) {
      parts.databaseHooks.userCreateBefore.push(async (user, context) =>
        (await userCreate(user, context)) === false ? false : user,
      );
    }
    if (provider.orgEntryCheck) parts.orgEntryChecks.push(provider.orgEntryCheck);
    parts.apiRoutes.push(...(provider.apiRoutes ?? []));
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

/** Lists that every module adds to, rather than replaces. */
const ADDITIVE_LISTS = new Set(["plugins", "disabledPaths"]);

/** Merges plain objects at every level, and concatenates ADDITIVE_LISTS. Anything else from `extra` replaces it. */
function mergeInto(target: Record<string, unknown>, extra: Record<string, unknown>) {
  for (const [key, value] of Object.entries(extra)) {
    const current = target[key];
    if (ADDITIVE_LISTS.has(key) && Array.isArray(current) && Array.isArray(value)) target[key] = [...current, ...value];
    else if (isPlainObject(current) && isPlainObject(value)) target[key] = mergeInto({ ...current }, value);
    else target[key] = value;
  }
  return target;
}

function mergeOptions(base: Record<string, unknown>, extra: Record<string, unknown>[]) {
  return extra.reduce((merged, options) => mergeInto(merged, options), { ...base });
}

async function runChain<T extends Record<string, unknown>>(
  steps: ((value: T, context: unknown) => Promise<T | false>)[],
  value: T,
  context: unknown,
): Promise<T | false> {
  let current = value;
  for (const step of steps) {
    const next = await step(current, context);
    if (next === false) return false;
    current = next;
  }
  return current;
}

/** The Better Auth options for these settings. Exported for the schema conformance test (tests/unit/auth-schema.test.ts). */
export function betterAuthOptions(environment: AuthEnvironment, parts: AuthParts): Record<string, unknown> {
  const { limits } = environment;
  const base: Record<string, unknown> = {
    appName: environment.brand?.name ?? "core-platform",
    baseURL: environment.baseURL,
    secret: environment.secret,
    trustedOrigins: environment.trustedOrigins,
    // Transactions keep multi-step writes atomic, and some extension plugins require them.
    database: drizzleAdapter(environment.db, {
      provider: "pg",
      schema: {
        ...AUTH_SCHEMA,
        ...Object.assign({}, ...environment.extensions.map((extension) => extension.authSchema)),
      },
      transaction: true,
    }),
    session: {
      // Better Auth slides expiresAt by this much on activity. The absolute and idle limits are checked by the
      // session-limits hook, from createdAt and from expiresAt minus this lifetime (research R4).
      expiresIn: limits.maxMs / 1000,
      updateAge: 15 * 60,
      cookieCache: { enabled: false },
      additionalFields: {
        activeOrgId: { type: "string", required: false, input: false },
        ssoProviderId: { type: "string", required: false, input: false },
      },
    },
    account: { encryptOAuthTokens: true },
    advanced: {
      cookiePrefix: "core-platform",
      // Better Auth skips its origin check when it detects a test runner. Setting it explicitly keeps the CSRF
      // protection the same in tests and production (FR-032).
      disableOriginCheck: false,
      ...(environment.ipAddress
        ? {
            ipAddress: {
              ...(environment.ipAddress.headers ? { ipAddressHeaders: environment.ipAddress.headers } : {}),
              ...(environment.ipAddress.trustedProxies ? { trustedProxies: environment.ipAddress.trustedProxies } : {}),
            },
          }
        : {}),
      database: { generateId: () => newId() },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        let changes: Record<string, unknown> | undefined;
        for (const hook of [...parts.before, ...parts.beforeLast]) {
          const result = await hook(ctx);
          if (!result) continue;
          changes = { ...changes, ...result.context };
          // Later hooks see the changed body.
          if (result.context.body) (ctx as { body: unknown }).body = result.context.body;
        }
        return changes ? { context: changes } : undefined;
      }),
      after: createAuthMiddleware(async (ctx) => {
        for (const hook of parts.after) await hook(ctx);
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user: Record<string, unknown>, context: unknown) => {
            const result = await runChain(parts.databaseHooks.userCreateBefore, user, context);
            return result === false ? false : { data: result };
          },
          after: async (user: Record<string, unknown>, context: unknown) => {
            for (const hook of parts.databaseHooks.userCreateAfter) await hook(user, context);
          },
        },
        update: {
          before: async (data: Record<string, unknown>, context: unknown) => {
            for (const hook of parts.databaseHooks.userUpdateBefore) await hook(data, context);
          },
        },
      },
      session: {
        create: {
          before: async (session: Record<string, unknown>, context: unknown) => {
            const result = await runChain(parts.databaseHooks.sessionCreateBefore, session, context);
            return result === false ? false : { data: result };
          },
          after: async (session: Record<string, unknown>, context: unknown) => {
            for (const hook of parts.databaseHooks.sessionCreateAfter) await hook(session, context);
          },
        },
      },
    },
  };
  return mergeOptions(base, parts.options);
}

let warnedAboutAddresses = false;

export function createCorePlatformAuth(options: CorePlatformAuthOptions): CorePlatformAuth {
  validate(options);
  if (process.env.NODE_ENV === "production" && !options.ipAddress && !warnedAboutAddresses) {
    // Per-source limits then trust X-Forwarded-For, which a client can set itself unless a proxy replaces it.
    warnedAboutAddresses = true;
    console.warn(
      "[core-platform] auth: no `ipAddress` option, so per-source sign-in limits trust X-Forwarded-For. Behind a proxy, set `ipAddress.headers` or `ipAddress.trustedProxies` (docs/auth.md). Per-account limits apply either way.",
    );
  }
  const signIn = resolveSignIn(options.signIn, options.socialProviders);
  const environment: AuthEnvironment = {
    // Everything the platform writes is sealed (src/server/trust). A console passes a database it already wrapped.
    db: trustedDatabase(options.db),
    baseURL: options.baseURL.replace(/\/$/, ""),
    secret: options.secret,
    mailer: options.mailer,
    brand: options.brand,
    selfSignUp: options.selfSignUp ?? false,
    orgMode: "multi",
    socialProviders: signIn.socialProviders,
    signInMethods: signIn.methods,
    trustedOrigins: options.trustedOrigins ?? [],
    ipAddress: options.ipAddress,
    background: options.background,
    limits: {
      idleMs: (options.session?.idleHours ?? 8) * HOUR * 1000,
      maxMs: (options.session?.maxHours ?? 24) * HOUR * 1000,
    },
    pages: {
      signIn: options.pages?.signIn ?? "/sign-in",
      chooseOrg: options.pages?.chooseOrg ?? "/choose-org",
      noOrg: options.pages?.noOrg ?? "/no-org",
      verifyEmail: options.pages?.verifyEmail ?? "/verify-email",
    },
    instance: {},
    extensions: options.extensions ?? [],
  };
  const parts = buildParts(environment);
  registerOpenApiRoute(parts);
  const resolvedOptions = betterAuthOptions(environment, parts);
  const instance = betterAuth(resolvedOptions as never) as unknown as BetterAuthInstance;
  environment.instance.current = instance;

  const apiPrefix = new URL("/api/core-platform/v1", environment.baseURL).pathname;
  const auth: CorePlatformAuth = {
    handler: routeHandlers((request) => instance.handler(request)),
    apiHandler: routeHandlers(async (request) => {
      const path = new URL(request.url).pathname.slice(apiPrefix.length);
      const route = parts.apiRoutes.find((candidate) =>
        candidate.path.endsWith("/*") ? path.startsWith(candidate.path.slice(0, -1)) : candidate.path === path,
      );
      // Every answer under /api/core-platform/v1 is the one error shape (feature 008, research R9).
      if (!route) return errorResponse("not_found");
      if (route.method !== "*" && route.method !== request.method) return errorResponse("method_not_allowed");
      try {
        return await route.handle(request);
      } catch (error) {
        // A service account key over its request limit, from a route without its own dispatcher (feature 008).
        if (error instanceof RateLimitedError) return error.response();
        console.error("[core-platform] API route failed", describeError(error));
        return errorResponse("internal");
      }
    }),
    betterAuth: instance,
  };
  registerAuth(auth, { instance, environment, parts, options: resolvedOptions });
  return auth;
}
