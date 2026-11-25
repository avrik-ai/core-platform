/**
 * Enforcing sign-in requirements (feature 012, research R4 and R5), in order:
 * - every new session: the providers' `sessionCreate` hooks run first and may refuse or say which provider signed the
 *   person in; then, for an email in a required domain, the session must meet the requirement through its provider's
 *   `satisfies`, or it isn't created;
 * - `/sign-in/email` and `/request-password-reset` are answered early with SSO_REQUIRED and where to sign in;
 * - entering an org with requirements needs a session that meets one of them.
 */
import "server-only";

import { APIError } from "better-auth/api";
import { and, eq } from "drizzle-orm";

import { orgMembers } from "../../db/schema/identity";
import type { SignInProvider } from "../extensions/types";
import { type AuthEnvironment, type AuthParts, authUser } from "./internals";
import { listRequirements, meets, providerUrlFor, requirementFor, UNVERIFIED_PROVIDER } from "./requirements";

/** Core's enforcement, with the providers' session hooks inside it so none can skip the check (research R4). */
export function requirementParts(environment: AuthEnvironment, parts: AuthParts) {
  const { db } = environment;
  const providers = () => environment.extensions.flatMap((extension) => extension.signIn.providers);

  parts.databaseHooks.sessionCreateBefore.push(async (session, context) => {
    let current = session;
    for (const provider of providers()) {
      if (!provider.sessionCreate) continue;
      let result: Awaited<ReturnType<NonNullable<SignInProvider["sessionCreate"]>>>;
      try {
        result = await provider.sessionCreate(current, context);
      } catch {
        return false;
      }
      if (result === false) return false;
      if (result?.providerId) current = { ...current, ssoProviderId: result.providerId };
    }
    const user = await authUser(context, db, String(current.userId));
    if (!user) return current;
    const requirement = await requirementFor(db, user.email);
    if (!requirement) return current;
    const providerId = typeof current.ssoProviderId === "string" ? current.ssoProviderId : null;
    if (!(await meets(providers(), requirement, providerId))) return false;
    // Personal tokens in orgs with requirements need a recent sign-in through the provider (003's FR-022c).
    await db
      .update(orgMembers)
      .set({ lastSsoAt: new Date() })
      .where(and(eq(orgMembers.orgId, requirement.orgId), eq(orgMembers.userId, String(current.userId))));
    return current;
  });

  parts.before.push(async (ctx) => {
    if (ctx.path !== "/sign-in/email" && ctx.path !== "/request-password-reset") return;
    const email = typeof ctx.body?.email === "string" ? ctx.body.email : "";
    const requirement = email ? await requirementFor(db, email) : null;
    if (!requirement) return;
    throw new APIError("FORBIDDEN", {
      code: "SSO_REQUIRED",
      message: "Your organization requires single sign-on.",
      ssoUrl: await providerUrlFor(providers(), requirement.orgId),
    });
  });

  parts.orgEntryChecks.push(async ({ orgId, ssoProviderId }) => {
    const requirements = await listRequirements(db, orgId);
    if (requirements.length === 0) return "ok";
    // One that doesn't verify might have named anyone's domain, so nobody enters until it's repaired.
    if (requirements.some((requirement) => requirement.provider === UNVERIFIED_PROVIDER)) return "sso-required";
    for (const requirement of requirements) {
      if (await meets(providers(), requirement, ssoProviderId)) return "ok";
    }
    return "sso-required";
  });

  parts.ssoUrlFor = (orgId) => providerUrlFor(providers(), orgId);
}
