/**
 * Email and password accounts (US1, FR-001 to FR-006): sign-up, verification, reset and email change, with the
 * mailer, the links module and the SSO rule for email changes.
 */
import "server-only";

import { APIError } from "better-auth/api";

import { changeEmailConfirmation, resetPasswordEmail, verificationEmail } from "./emails";
import type { AuthEnvironment, AuthParts } from "./internals";
import { trackLink } from "./links";
import { hashKeyedPassword, upgradePassword, verifyKeyedPassword } from "./password-hash";
import { requirementFor } from "./requirements";

type LinkData = { user: { id: string; email: string }; url: string; token: string };

/** The claims of a Better Auth verification token, read without verifying it. Better Auth verifies it. */
export function verificationClaims(token: string): {
  email?: string;
  updateTo?: string;
  userId?: string;
  requestType?: string;
} {
  try {
    const payload = token.split(".")[1] ?? "";
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return {};
  }
}

/**
 * Sends an email without making the response wait for it. A reset or sign-up request answers the same way whether or
 * not the address is registered, and waiting for the mail server only when it is would show the difference in how
 * long the answer takes. A failure is logged, without the message: it holds a link.
 */
function sendLater(environment: AuthEnvironment, what: string, sending: Promise<void>) {
  const work = sending.catch((error: unknown) => {
    console.error(`[core-platform] auth: couldn't send ${what}: ${error instanceof Error ? error.message : "failed"}`);
  });
  environment.background?.(work);
}

export function accountParts(environment: AuthEnvironment, parts: AuthParts) {
  const { mailer, brand } = environment;

  // A password stored before the installation was protected takes the keyed form once its owner signs in with it.
  parts.after.push(async (ctx) => {
    if (ctx.path !== "/sign-in/email" || typeof ctx.body?.password !== "string") return;
    const userId = (ctx.context as { newSession?: { user?: { id?: unknown } } | null }).newSession?.user?.id;
    if (typeof userId === "string") await upgradePassword(environment.db, userId, ctx.body.password);
  });

  parts.options.push({
    emailAndPassword: {
      enabled: true,
      // Also what keeps sign-up from revealing registered emails (research R6).
      requireEmailVerification: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      // Sign-up is gated by the before hook below, so an invitation can allow it when self sign-up is off.
      disableSignUp: false,
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      // Keyed with the installation key, so a copy of the database can't test passwords (docs/security.md).
      password: {
        hash: (password: string) => hashKeyedPassword(environment.db, password),
        verify: ({ hash, password }: { hash: string; password: string }) =>
          verifyKeyedPassword(environment.db, hash, password),
      },
      sendResetPassword: async ({ user, url, token }: LinkData) => {
        await trackLink(environment, "reset-password", user.id, token);
        sendLater(
          environment,
          "a password reset email",
          mailer.send(resetPasswordEmail(brand, { to: user.email, url })),
        );
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      // An unverified person who signs in gets a fresh link, as the sign-in screen tells them.
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60,
      sendVerificationEmail: async ({ user, url, token }: LinkData) => {
        await trackLink(environment, "verify-email", user.id, token);
        sendLater(environment, "a verification email", mailer.send(verificationEmail(brand, { to: user.email, url })));
      },
    },
    user: {
      changeEmail: {
        enabled: true,
        // Sent to the current address, which approves the change. The new address is then verified (spec edge case).
        sendChangeEmailConfirmation: async ({ user, newEmail, url, token }: LinkData & { newEmail: string }) => {
          await trackLink(environment, "change-email", user.id, token);
          await mailer.send(changeEmailConfirmation(brand, { to: user.email, newEmail, url }));
        },
      },
    },
    // Reset tokens are stored as SHA-256 hashes, so the database holds no usable links.
    verification: { storeIdentifier: "hashed" },
  });

  parts.before.push(async (ctx) => {
    if (ctx.path === "/sign-up/email" && !environment.selfSignUp) {
      const email = typeof ctx.body?.email === "string" ? ctx.body.email : "";
      let allowed = false;
      for (const check of parts.signUpChecks) {
        if (await check({ email, headers: ctx.headers })) {
          allowed = true;
          break;
        }
      }
      if (!allowed) {
        throw new APIError("FORBIDDEN", { code: "SIGN_UP_DISABLED", message: "Sign-up needs an invitation." });
      }
    }
    if (ctx.path === "/change-email" && typeof ctx.body?.newEmail === "string") {
      const current = ctx.context.session?.user?.email as string | undefined;
      const sso =
        (current ? await requirementFor(environment.db, current) : null) ??
        (await requirementFor(environment.db, ctx.body.newEmail));
      if (sso) {
        throw new APIError("FORBIDDEN", {
          code: "SSO_REQUIRED",
          message: "Your organization manages this email address through single sign-on.",
        });
      }
    }
  });
}
