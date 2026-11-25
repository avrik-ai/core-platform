/**
 * Who is calling, checked on every request (FR-007, FR-033, research R4). These calls establish identity only: what
 * the caller may do is `authorize()`, in feature 004.
 */
import "server-only";

import { and, eq, isNull } from "drizzle-orm";

import { sessions } from "../../db/schema/auth";
import { orgMembers, orgs, users } from "../../db/schema/identity";
import { sameOriginPath } from "../../platform/auth/safe-path";
import { errorResponse } from "../api/errors";
import { rowVerifies } from "../trust/verify";
import type { CorePlatformAuth } from "./create-auth";
import { type AuthInternals, internalsOf } from "./internals";
import { currentInGroup } from "./trust-checks";

export type Principal =
  | { type: "user"; userId: string; email: string; name: string }
  | { type: "service_account"; serviceAccountId: string; name: string };

export type RequestIdentity = {
  principal: Principal;
  /**
   * The request's org. For a session: the org the request names with `x-core-platform-org` (feature 013), else the
   * session's last-used org; null when neither can be entered. For a credential: its own org.
   */
  orgId: string | null;
  /** Set only for credentials limited to one App. */
  appId: string | null;
  via: "session" | "api_key" | "personal_token" | "token";
  /**
   * The api_keys id of the key or personal token used, directly or through a short-lived token's `cid` (feature 008,
   * research R5).
   */
  credentialId?: string;
  /** A service account key's name and prefix, which audit records include (feature 008, FR-010). */
  credentialLabel?: { name: string; prefix: string };
  sessionId?: string;
  /** Set when the session came from SSO. */
  ssoProviderId?: string;
  /** Set when the session's current org stopped being reachable on this request (feature 005, FR-025). */
  orgUnavailable?: boolean;
};

type SessionResult = {
  session: { id: string; userId: string; activeOrgId?: string | null; ssoProviderId?: string | null };
  user: { id: string };
} | null;

/**
 * Feature 013 (research R4): the header a page's requests name their org with. It chooses the org of a session request,
 * after the same entry checks the last-used org gets; for a credential, it must name the credential's own org.
 */
export const ORG_HEADER = "x-core-platform-org";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The org a request names, or undefined when it names none. A malformed value names no org anyone can enter. */
export function requestedOrg(headers: Headers): string | null | undefined {
  const value = headers.get(ORG_HEADER);
  if (value === null || value === "") return undefined;
  return UUID.test(value) ? value.toLowerCase() : null;
}

export type OrgEntry = "ok" | "not-found" | "sso-required";

/**
 * Whether the person may enter the org now: an active member of an org that isn't removed, and every org entry check
 * (sign-in requirements, extensions' providers) passes for this session.
 */
export async function orgEntry(
  internals: AuthInternals,
  input: { userId: string; orgId: string; ssoProviderId: string | null },
): Promise<OrgEntry> {
  if (!(await isActiveMember(internals, input.userId, input.orgId))) return "not-found";
  for (const check of internals.parts.orgEntryChecks) {
    if ((await check(input)) === "sso-required") return "sso-required";
  }
  return "ok";
}

/** Whether the person may still be in this org: the org isn't removed and the membership is active. */
export async function isActiveMember(internals: AuthInternals, userId: string, orgId: string): Promise<boolean> {
  const { db } = internals.environment;
  const [row] = await db
    .select({ member: orgMembers, org: orgs })
    .from(orgMembers)
    .innerJoin(orgs, eq(orgs.id, orgMembers.orgId))
    .where(
      and(
        eq(orgMembers.userId, userId),
        eq(orgMembers.orgId, orgId),
        eq(orgMembers.status, "active"),
        isNull(orgs.removedAt),
      ),
    );
  // Both records must be the platform's own (docs/security.md): a membership written with SQL enters nobody.
  return Boolean(row && (await rowVerifies(db, orgMembers, row.member)) && (await rowVerifies(db, orgs, row.org)));
}

/** The identity of a session cookie in these headers, or null. Used by requireSession and authenticateRequest. */
export async function resolveSessionIdentity(
  auth: CorePlatformAuth,
  headers: Headers,
): Promise<RequestIdentity | null> {
  return resolveSessionIdentityWith(internalsOf(auth), headers);
}

/** The same, from inside the authentication modules, which have the internals rather than the auth object. */
export async function resolveSessionIdentityWith(
  internals: AuthInternals,
  headers: Headers,
): Promise<RequestIdentity | null> {
  const { db } = internals.environment;
  // The session-limits hook runs first and deletes an expired session, so this returns null for it.
  const result = (await internals.instance.api.getSession({ headers })) as SessionResult;
  if (!result) return null;

  // The session and the person it names must both be the platform's own records (docs/security.md): a session row
  // someone pointed at another person with SQL, or a person changed with SQL, signs nobody in.
  const [session] = await db.select().from(sessions).where(eq(sessions.id, result.session.id));
  if (!session || session.userId !== result.user.id || !(await rowVerifies(db, sessions, session))) return null;
  const [user] = await db.select().from(users).where(eq(users.id, result.user.id));
  if (!(await rowVerifies(db, users, user))) return null;
  if (user && !(await currentInGroup(db, user.id, [{ table: "users", row: user }]))) return null;
  if (!user || user.removedAt || user.status !== "active") {
    await db.delete(sessions).where(eq(sessions.id, result.session.id));
    return null;
  }

  // What the session grants comes from the record that verified, not from Better Auth's own read of it.
  const ssoProviderId = session.ssoProviderId ?? null;
  let orgId: string | null;
  let orgUnavailable = false;
  const requested = requestedOrg(headers);
  if (requested !== undefined) {
    // The page's own org, whatever another tab chose: an org the person can't enter is no org, never a fallback.
    orgId =
      requested && (await orgEntry(internals, { userId: user.id, orgId: requested, ssoProviderId })) === "ok"
        ? requested
        : null;
  } else {
    orgId = session.activeOrgId ?? null;
    if (orgId) {
      const allowed = (await orgEntry(internals, { userId: user.id, orgId, ssoProviderId })) === "ok";
      if (!allowed) {
        await db.update(sessions).set({ activeOrgId: null }).where(eq(sessions.id, result.session.id));
        orgId = null;
      }
      orgUnavailable = !allowed;
    }
  }

  return {
    principal: { type: "user", userId: user.id, email: user.email, name: user.name },
    orgId,
    appId: null,
    via: "session",
    sessionId: result.session.id,
    ...(ssoProviderId ? { ssoProviderId } : {}),
    ...(orgUnavailable ? { orgUnavailable: true } : {}),
  };
}

/** Whether the person belongs to any org at all, to choose between the choose-org and no-org screens. */
async function hasAnyOrg(internals: AuthInternals, userId: string): Promise<boolean> {
  const [row] = await internals.environment.db
    .select({ id: orgMembers.id })
    .from(orgMembers)
    .innerJoin(orgs, eq(orgs.id, orgMembers.orgId))
    .where(and(eq(orgMembers.userId, userId), eq(orgMembers.status, "active"), isNull(orgs.removedAt)))
    .limit(1);
  return Boolean(row);
}

/** Only same-origin paths, so a crafted link can't send people to another site after signing in. */
export function safeReturnPath(path: string | undefined | null): string | undefined {
  return sameOriginPath(path);
}

/**
 * Where requireSession sends a request that isn't allowed through, or null to let it through. Separate from
 * requireSession so tests can call it without Next.js.
 */
export async function sessionRedirect(
  auth: CorePlatformAuth,
  identity: RequestIdentity | null,
  options: { requireOrg?: boolean; returnTo?: string } = {},
): Promise<string | null> {
  const internals = internalsOf(auth);
  const { pages } = internals.environment;
  const returnTo = safeReturnPath(options.returnTo);
  const withReturn = (page: string) => (returnTo ? `${page}?callbackURL=${encodeURIComponent(returnTo)}` : page);
  if (!identity) return withReturn(pages.signIn);
  if (options.requireOrg && !identity.orgId && identity.principal.type === "user") {
    // When the current org just became unreachable, the screen says so (feature 005, FR-025).
    const notice = (page: string) =>
      identity.orgUnavailable ? `${page}${page.includes("?") ? "&" : "?"}notice=org-unavailable` : page;
    return (await hasAnyOrg(internals, identity.principal.userId))
      ? notice(withReturn(pages.chooseOrg))
      : notice(pages.noOrg);
  }
  return null;
}

/**
 * For server components and server actions. Redirects to sign-in when unauthenticated (FR-033), and with
 * `requireOrg`, to the choose-org or no-org screen when there's no current org. `returnTo` is the page to come back
 * to after signing in.
 */
export async function requireSession(
  auth: CorePlatformAuth,
  options: { requireOrg?: boolean; returnTo?: string } = {},
): Promise<RequestIdentity> {
  const { headers } = await import("next/headers");
  const { redirect } = await import("next/navigation");
  const identity = await resolveSessionIdentity(auth, await headers());
  const target = await sessionRedirect(auth, identity, options);
  if (target || !identity) return redirect(target ?? internalsOf(auth).environment.pages.signIn);
  return identity;
}

/**
 * For route handlers. Accepts a session cookie, and with US4, an API key, a personal token or a short-lived token.
 * Throws RateLimitedError for a service account key over its request limit (feature 008, FR-013a): answer it with
 * `error.response()`.
 */
export async function authenticateRequest(auth: CorePlatformAuth, request: Request): Promise<RequestIdentity | null> {
  const internals = internalsOf(auth);
  for (const resolve of internals.parts.credentialResolvers) {
    const identity = await resolve(request);
    if (identity === undefined) continue;
    // A credential acts only in its own org: a request naming another one acts in none, so its routes are not found.
    const requested = requestedOrg(request.headers);
    if (identity && requested !== undefined && requested !== identity.orgId) return { ...identity, orgId: null };
    return identity;
  }
  return resolveSessionIdentity(auth, request.headers);
}

/** A 401 response with a WWW-Authenticate header, for route handlers when authenticateRequest returns null. */
export function unauthenticated(): Response {
  return errorResponse("unauthenticated", undefined, {}, { "www-authenticate": 'Bearer realm="core-platform"' });
}
