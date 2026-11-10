/**
 * Enterprise SSO (US6, FR-014 to FR-018, research R11): SAML and OIDC through @better-auth/sso, without the
 * organization plugin. Each SSO provider belongs to one org. Providers are configured with the operator CLI (admin.ts),
 * so the plugin's own management endpoints are off until feature 004 puts Cedar in front of them.
 */
import "server-only";

import { sso } from "@better-auth/sso";
import { APIError } from "better-auth/api";
import { and, eq, gt, isNotNull, isNull } from "drizzle-orm";

import { sessions } from "../../db/schema/auth";
import { orgMembers } from "../../db/schema/identity";
import { orgDomains, ssoProviders } from "../../db/schema/sso";
import { orgRequiresSso } from "./credentials";
import { emailDomain, ssoRequiredDomain } from "./domains";
import { type AuthEnvironment, type AuthParts, authUser, internalAdapterOf } from "./internals";

type HookContext = { path?: string; params?: Record<string, string> } | null;

/** The SSO provider whose callback is running, if this is one. */
function ssoCallbackProvider(context: unknown): string | null {
  const { path, params } = (context as HookContext) ?? {};
  if (!path?.startsWith("/sso/")) return null;
  return params?.providerId ?? null;
}

/** Plugin endpoints that manage providers. The CLI does that until feature 004 adds Cedar in front of them. */
const MANAGEMENT_PATHS = [
  "/sso/register",
  "/sso/update-provider",
  "/sso/delete-provider",
  "/sso/providers",
  "/sso/get-provider",
  "/sso/request-domain-verification",
  "/sso/verify-domain",
];

export function ssoParts(environment: AuthEnvironment, parts: AuthParts) {
  const { db } = environment;

  async function provider(providerId: string) {
    const [row] = await db
      .select({ orgId: ssoProviders.organizationId })
      .from(ssoProviders)
      .where(eq(ssoProviders.providerId, providerId));
    return row ?? null;
  }

  /** Whether the email is in one of the org's verified domains: just-in-time provisioning's boundary (FR-017). */
  async function inVerifiedDomain(orgId: string, email: string) {
    const [row] = await db
      .select({ id: orgDomains.id })
      .from(orgDomains)
      .where(
        and(eq(orgDomains.orgId, orgId), eq(orgDomains.domain, emailDomain(email)), isNotNull(orgDomains.verifiedAt)),
      );
    return Boolean(row);
  }

  async function ssoUrlFor(orgId: string): Promise<string | null> {
    const [row] = await db
      .select({ providerId: ssoProviders.providerId })
      .from(ssoProviders)
      .where(and(eq(ssoProviders.organizationId, orgId), eq(ssoProviders.domainVerified, true)))
      .orderBy(ssoProviders.createdAt)
      .limit(1);
    return row ? `${environment.pages.signIn}?sso=${encodeURIComponent(row.providerId)}` : null;
  }
  parts.ssoUrlFor = ssoUrlFor;

  parts.options.push({
    plugins: [
      sso({
        // Only providers whose domains the org has proven it owns can sign people in (FR-014).
        domainVerification: { enabled: true },
        organizationProvisioning: { disabled: true },
        provisionUserOnEveryLogin: true,
        // Memberships come from here, not from the organization plugin (FR-017), and last_sso_at feeds FR-022c.
        provisionUser: async ({ user, provider: signedInWith }) => {
          const orgId = String(signedInWith.organizationId);
          const now = new Date();
          await db
            .insert(orgMembers)
            .values({ orgId, userId: user.id, status: "active", lastSsoAt: now, lastUsedAt: now })
            .onConflictDoUpdate({
              target: [orgMembers.orgId, orgMembers.userId],
              set: { lastSsoAt: now, lastUsedAt: now },
            });
          // A first-time person had no membership when their session was created, so set its org now.
          await db
            .update(sessions)
            .set({ activeOrgId: orgId })
            .where(
              and(
                eq(sessions.userId, user.id),
                eq(sessions.ssoProviderId, signedInWith.providerId),
                isNull(sessions.activeOrgId),
                gt(sessions.createdAt, new Date(now.getTime() - 5 * 60_000)),
              ),
            );
        },
        complianceProviderMutation: async () => {
          throw new APIError("FORBIDDEN", {
            code: "SSO_PROVIDER_MANAGED",
            message: "SSO connections are configured with the core-platform CLI.",
          });
        },
        saml: { requireTimestamps: true, enableInResponseToValidation: true },
      }),
    ],
    disabledPaths: MANAGEMENT_PATHS,
  });

  // A first sign-in through SSO creates the account only for an email in the provider's org's verified domains, and
  // the identity provider vouches for the address (FR-017).
  parts.databaseHooks.userCreateBefore.push(async (user, context) => {
    const providerId = ssoCallbackProvider(context);
    if (!providerId) return user;
    const owner = await provider(providerId);
    if (!owner || !(await inVerifiedDomain(owner.orgId, String(user.email)))) return false;
    return { ...user, emailVerified: true };
  });

  // Every session passes through here, so this is where SSO is enforced (FR-016, research R11). It runs before the
  // email-verification check in social.ts.
  parts.databaseHooks.sessionCreateBefore.push(async (session, context) => {
    const user = await authUser(context, db, String(session.userId));
    if (!user) return false;
    const providerId = ssoCallbackProvider(context);
    if (providerId) {
      const owner = await provider(providerId);
      // An identity provider can only sign in people from its own org's domains, never another org's.
      if (!owner || !(await inVerifiedDomain(owner.orgId, user.email))) return false;
      // Through Better Auth, inside its transaction, which may hold this user's row.
      if (!user.emailVerified)
        await internalAdapterOf(context)?.updateUser(String(session.userId), { emailVerified: true });
      return { ...session, ssoProviderId: providerId };
    }
    // Any other way in, for an email in an SSO-required domain, gets no session: password, social, or the sign-in
    // after email verification.
    return (await ssoRequiredDomain(db, user.email)) ? false : session;
  });

  // The same rule, answered early with a code the sign-in screen understands.
  parts.before.push(async (ctx) => {
    if (ctx.path !== "/sign-in/email" && ctx.path !== "/request-password-reset") return;
    const email = typeof ctx.body?.email === "string" ? ctx.body.email : "";
    const required = email ? await ssoRequiredDomain(db, email) : null;
    if (!required) return;
    throw new APIError("FORBIDDEN", {
      code: "SSO_REQUIRED",
      message: "Your organization requires single sign-on.",
      ssoUrl: await ssoUrlFor(required.orgId),
    });
  });

  // Entering an SSO-required org needs a session from one of its own providers (FR-018).
  parts.orgEntryChecks.push(async ({ orgId, ssoProviderId }) => {
    if (!(await orgRequiresSso(db, orgId))) return "ok";
    if (!ssoProviderId) return "sso-required";
    const owner = await provider(ssoProviderId);
    return owner?.orgId === orgId ? "ok" : "sso-required";
  });
}
