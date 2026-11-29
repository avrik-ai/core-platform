/**
 * State shared by the authentication modules. Not exported from `./server`: products only see the CorePlatformAuth
 * object, and these internals are looked up from it.
 */
import "server-only";

import type { createAuthMiddleware } from "better-auth/api";

import type { CorePlatformDatabase } from "../../db/migrate";
import { accounts, jwks, rateLimits, sessions, verifications } from "../../db/schema/auth";
import { users } from "../../db/schema/identity";
import type { DescribedRoute, RouteApi } from "../api/describe";
import type { Extension } from "../extensions/types";
import type { BrandEmailOptions } from "./emails";
import type { RequestIdentity } from "./identity";
import type { Mailer } from "./mailer";
import type { SignInMethod, SocialProvidersOptions } from "./sign-in-methods";

/** Better Auth's models, mapped to our tables (research R2). */
export const AUTH_SCHEMA = {
  user: users,
  session: sessions,
  account: accounts,
  verification: verifications,
  jwks,
  rateLimit: rateLimits,
};

export type RouteHandler = (request: Request) => Promise<Response>;

export type AuthEnvironment = {
  db: CorePlatformDatabase;
  baseURL: string;
  secret: string;
  mailer: Mailer;
  brand: BrandEmailOptions | undefined;
  selfSignUp: boolean;
  /**
   * Feature 013: in a single-org installation, a person's first session joins its one org (research R8). A console sets
   * it from its directory options; auth on its own behaves as multi-org.
   */
  orgMode: "single" | "multi";
  /** The enabled providers' credentials only (sign-in-methods.ts). */
  socialProviders: SocialProvidersOptions;
  /** The sign-in methods this installation offers, in a fixed order. */
  signInMethods: SignInMethod[];
  trustedOrigins: string[];
  ipAddress: { headers?: string[]; trustedProxies?: string[] } | undefined;
  /** Keeps work that finishes after the response alive (create-auth.ts, `background`). */
  background: ((work: Promise<unknown>) => void) | undefined;
  limits: { idleMs: number; maxMs: number };
  pages: { signIn: string; chooseOrg: string; noOrg: string; verifyEmail: string };
  /** Set once Better Auth is created, for hooks that call its API. */
  instance: { current?: BetterAuthInstance };
  /** Feature 012: the console's extensions, checked by defineExtension. */
  extensions: readonly Extension[];
};

/** The context Better Auth passes to hooks. */
export type AuthHookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];
/** A hook may return context changes, such as a body with defaults filled in, which Better Auth merges in. */
// biome-ignore lint/suspicious/noConfusingVoidType: most hooks return nothing, which TypeScript types as void.
export type AuthHook = (ctx: AuthHookContext) => Promise<void | { context: Record<string, unknown> }>;

/** The extension points the authentication modules in this folder add to. */
export type AuthParts = {
  before: AuthHook[];
  /**
   * Before-hooks that run after every other module's: for work that must happen only once no other hook will refuse
   * the request, since Better Auth skips the after-hooks when a before-hook throws.
   */
  beforeLast: AuthHook[];
  after: AuthHook[];
  /** Better Auth options merged over the defaults, such as emailAndPassword or plugins. */
  options: Record<string, unknown>[];
  databaseHooks: {
    userCreateBefore: ((user: Record<string, unknown>, context: unknown) => Promise<Record<string, unknown> | false>)[];
    userCreateAfter: ((user: Record<string, unknown>, context: unknown) => Promise<void>)[];
    /** Runs before any change to a user's row, with the changed fields only. Throw to refuse the change. */
    userUpdateBefore: ((data: Record<string, unknown>, context: unknown) => Promise<void>)[];
    sessionCreateBefore: ((
      session: Record<string, unknown>,
      context: unknown,
    ) => Promise<Record<string, unknown> | false>)[];
    sessionCreateAfter: ((session: Record<string, unknown>, context: unknown) => Promise<void>)[];
  };
  /**
   * Routes under /api/core-platform/v1, served by apiHandler. A path ending in "/*" matches everything below it. A
   * group lists the routes it serves through `routes`, and a single route describes itself with `api` (feature 008).
   */
  apiRoutes: {
    method: string;
    path: string;
    handle: RouteHandler;
    tag?: string;
    api?: RouteApi;
    routes?: () => DescribedRoute[];
  }[];
  /**
   * Ways to sign up when self sign-up is off: each says whether this sign-up may go ahead, such as one carrying a
   * pending invitation for the same address (feature 005, FR-004).
   */
  signUpChecks: ((input: { email: string; headers: Headers | undefined }) => Promise<boolean>)[];
  /**
   * Whether a new person may get an account through a social provider while self sign-up is off: given the email the
   * provider verified, such as one with a pending invitation (directory). Any check saying yes allows it.
   */
  providerSignUpChecks: ((input: { email: string }) => Promise<boolean>)[];
  /** Conditions for entering an org beyond an active membership, such as an SSO session (US6). */
  orgEntryChecks: ((input: OrgEntryInput) => Promise<"ok" | "sso-required">)[];
  /** Where an org's SSO sign-in starts, for SSO_REQUIRED responses (US6). */
  ssoUrlFor: (orgId: string) => Promise<string | null>;
  /** Credentials other than the session cookie, for authenticateRequest (US4). */
  credentialResolvers: ((request: Request) => Promise<RequestIdentity | null | undefined>)[];
};

export type OrgEntryInput = { userId: string; orgId: string; ssoProviderId: string | null };

/** The parts of a Better Auth instance this package uses. Its full type is too large to carry around. */
export type BetterAuthInstance = {
  handler: RouteHandler;
  /** The endpoints this package calls on the server. Their results are checked where they're used. */
  api: {
    getSession(input: { headers: Headers }): Promise<unknown>;
    sendVerificationEmail(input: { body: Record<string, unknown> }): Promise<unknown>;
  };
};

export type AuthInternals = {
  instance: BetterAuthInstance;
  environment: AuthEnvironment;
  parts: AuthParts;
  /** The options Better Auth was created with, for the schema conformance test. */
  options: Record<string, unknown>;
};

const registry = new WeakMap<object, AuthInternals>();

export function registerAuth(auth: object, internals: AuthInternals) {
  registry.set(auth, internals);
}

export function internalsOf(auth: object): AuthInternals {
  const internals = registry.get(auth);
  if (!internals) throw new Error("Pass the object that createCorePlatformAuth returned.");
  return internals;
}

type InternalAdapter = {
  findUserById(id: string): Promise<{ id: string; email: string; emailVerified: boolean } | null>;
  updateUser(id: string, data: Record<string, unknown>): Promise<unknown>;
};

/** Better Auth's internal adapter for the current request, which reads and writes inside its transaction. */
export function internalAdapterOf(context: unknown): InternalAdapter | null {
  return (context as { context?: { internalAdapter?: InternalAdapter } } | null)?.context?.internalAdapter ?? null;
}

/**
 * A user's Better Auth fields. Database hooks run inside Better Auth's transaction, where a user created a moment ago
 * isn't visible to our own connection yet, so this reads through Better Auth when it can.
 */
export async function authUser(
  context: unknown,
  db: CorePlatformDatabase,
  userId: string,
): Promise<{ email: string; emailVerified: boolean } | null> {
  const adapter = internalAdapterOf(context);
  if (adapter) return adapter.findUserById(userId);
  const { eq } = await import("drizzle-orm");
  const [row] = await db
    .select({ email: users.email, emailVerified: users.emailVerified })
    .from(users)
    .where(eq(users.id, userId));
  return row ?? null;
}
