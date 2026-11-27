/**
 * Google, GitHub and Microsoft sign-in (US2, FR-009, FR-010, research R10). Each is offered only when the installation
 * configures it. Better Auth links a provider to an existing account only when the provider says the email is
 * verified; a new person whose provider email isn't verified gets a verification email and no session until then.
 */
import "server-only";

import { APIError } from "better-auth/api";

import type { SignInOption } from "../extensions/types";
import { type AppleOptions, appleSecretSource } from "./apple";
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
  const { google, apple, microsoft, linkedin, github } = environment.socialProviders;
  // Without self sign-up, only people who already have an account, or an invitation, can sign in with a provider. The
  // gate below decides, so Better Auth is always allowed to try.
  const disableImplicitSignUp = false;
  parts.options.push({
    socialProviders: {
      ...(google ? { google: { ...google, disableImplicitSignUp } } : {}),
      ...(apple ? { apple: appleProvider(apple, disableImplicitSignUp) } : {}),
      ...(microsoft
        ? { microsoft: { ...microsoft, tenantId: microsoft.tenantId ?? "common", disableImplicitSignUp } }
        : {}),
      ...(linkedin ? { linkedin: { ...linkedin, disableImplicitSignUp } } : {}),
      ...(github ? { github: { ...github, disableImplicitSignUp } } : {}),
    },
    account: { accountLinking: { enabled: true } },
  });

  // A new person through a social provider: allowed with self sign-up on, or, with it off, when the provider verified
  // the email and a check (a pending invitation for it) allows it. Better Auth's own setting can be overridden by a
  // client asking to sign up (`requestSignUp`), so this is what enforces self sign-up for providers.
  parts.databaseHooks.userCreateBefore.push(async (user, context) => {
    const path = (context as { path?: string } | null)?.path ?? "";
    if (!socialPath(path) || environment.selfSignUp) return user;
    const email = typeof user.email === "string" ? user.email : "";
    if (user.emailVerified === true && email) {
      for (const check of parts.providerSignUpChecks) if (await check({ email })) return user;
    }
    // The sign-in screen shows this as "Sign-up needs an invitation". Only the address's owner gets this far, since the
    // provider verified it, so it reveals nothing.
    throw new APIError("FORBIDDEN", { code: "signup_disabled", message: "Sign-up needs an invitation." });
  });

  // Nobody gets a session before their email is verified (FR-001, FR-010). Password sign-in already refuses them;
  // this also covers social sign-in, where a new account's provider email may be unverified.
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

/**
 * Apple's options for Better Auth, with a client secret core-platform makes and renews: read on every use, so a
 * renewed one is picked up (apple.ts). The name Apple sends on the first sign-in becomes the person's name; later
 * sign-ins send none and leave it as it is.
 */
function appleProvider(options: AppleOptions, disableImplicitSignUp: boolean) {
  const secret = appleSecretSource(options);
  return {
    clientId: options.clientId,
    // An iOS app's ID tokens name its bundle ID; the web's name the Services ID. Both are accepted.
    ...(options.appBundleId ? { audience: [options.clientId, options.appBundleId] } : {}),
    disableImplicitSignUp,
    get clientSecret() {
      return secret();
    },
  };
}
