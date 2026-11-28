/**
 * Google, GitHub, Microsoft and LinkedIn sign-in (US2, FR-009, FR-010, research R10). Each is offered only when the
 * installation configures it. A provider is trusted about an email address only when it says the address is verified:
 * otherwise Better Auth doesn't link it to an existing account, and the check below doesn't make a new one.
 */
import "server-only";

import { APIError } from "better-auth/api";

import type { SignInOption } from "../extensions/types";
import type { CorePlatformAuth } from "./create-auth";
import { type AuthEnvironment, type AuthParts, authUser, internalsOf } from "./internals";
import type { SignInMethod, SocialProviderId } from "./sign-in-methods";

export type { SocialProviderId } from "./sign-in-methods";

/** The providers this installation offers, in a stable order, for SignInScreen's buttons. */
export function getEnabledProviders(auth: CorePlatformAuth): SocialProviderId[] {
  return internalsOf(auth).environment.signInMethods.filter((method): method is SocialProviderId => method !== "email");
}

/** Every sign-in method this installation offers, email included when it's on. */
export function getSignInMethods(auth: CorePlatformAuth): SignInMethod[] {
  return [...internalsOf(auth).environment.signInMethods];
}

/** Feature 012: the sign-in options the extensions' providers declare, for SignInScreen's `signInOptions`. */
export function getSignInOptions(auth: CorePlatformAuth): SignInOption[] {
  return internalsOf(auth).environment.extensions.flatMap((extension) =>
    extension.signIn.providers.flatMap((provider) => (provider.option ? [provider.option] : [])),
  );
}

export function socialParts(environment: AuthEnvironment, parts: AuthParts) {
  const { google, microsoft, linkedin, github } = environment.socialProviders;
  // Without self sign-up, only people who already have an account, or an invitation, can sign in with a provider. The
  // gate below decides, so Better Auth is always allowed to try.
  const disableImplicitSignUp = false;
  parts.options.push({
    socialProviders: {
      ...(google ? { google: { ...google, disableImplicitSignUp } } : {}),
      ...(microsoft
        ? { microsoft: { ...microsoft, tenantId: microsoft.tenantId ?? "common", disableImplicitSignUp } }
        : {}),
      ...(linkedin ? { linkedin: { ...linkedin, disableImplicitSignUp } } : {}),
      ...(github ? { github: { ...github, disableImplicitSignUp } } : {}),
    },
    account: { accountLinking: { enabled: true } },
  });

  // A new person through a social provider: allowed with self sign-up on, or, with it off, when a check (a pending
  // invitation for the email) allows it. Better Auth's own setting can be overridden by a client asking to sign up
  // (`requestSignUp`), so this is what enforces self sign-up for providers.
  parts.databaseHooks.userCreateBefore.push(async (user, context) => {
    const path = (context as { path?: string } | null)?.path ?? "";
    if (!socialPath(path)) return user;
    const email = typeof user.email === "string" ? user.email : "";
    // Anyone can register someone else's address with a provider that doesn't verify it. An account made from that,
    // linked to their provider identity, would be theirs to sign in to once the address's owner verified it.
    if (user.emailVerified !== true || !email) {
      throw new APIError("FORBIDDEN", {
        code: "email_not_verified",
        message: "The provider hasn't verified this email address.",
      });
    }
    if (environment.selfSignUp) return user;
    for (const check of parts.providerSignUpChecks) if (await check({ email })) return user;
    // The sign-in screen shows this as "Sign-up needs an invitation". Only the address's owner gets this far, since the
    // provider verified it, so it reveals nothing.
    throw new APIError("FORBIDDEN", { code: "signup_disabled", message: "Sign-up needs an invitation." });
  });

  // Nobody gets a session before their email is verified (FR-001, FR-010). Password sign-in already refuses them;
  // this also covers a provider linked to an account whose own email was never verified.
  parts.databaseHooks.sessionCreateBefore.push(async (session, context) => {
    const user = await authUser(context, environment.db, String(session.userId));
    if (!user || user.emailVerified) return session;
    const path = (context as { path?: string } | null)?.path ?? "";
    if (path.startsWith("/callback/")) {
      await environment.instance.current?.api.sendVerificationEmail({
        body: { email: user.email, callbackURL: `${environment.pages.verifyEmail}?verified=1` },
      });
    }
    return false;
  });
}

/** Whether a route signs in through a social provider: a provider's callback, or the ID-token sign-in. */
function socialPath(path: string): boolean {
  return path === "/sign-in/social" || path.startsWith("/callback/");
}
