"use client";

import { createAuthClient } from "better-auth/react";

import { sameOriginPath } from "./safe-path";

/** The social providers SignInScreen can offer. Pass what getEnabledProviders(auth) returns. */
export type SocialProvider = "google" | "microsoft" | "linkedin" | "github";

export const PROVIDER_LABELS: Record<SocialProvider, string> = {
  google: "Google",
  microsoft: "Microsoft",
  linkedin: "LinkedIn",
  github: "GitHub",
};

/** Where a product mounts each screen, and the authentication handler (contracts/screens-cli-go.md). */
export type AuthScreenPaths = {
  signIn: string;
  signUp: string;
  verifyEmail: string;
  forgotPassword: string;
  resetPassword: string;
  chooseOrg: string;
  noOrg: string;
};

export const DEFAULT_PATHS: AuthScreenPaths = {
  signIn: "/sign-in",
  signUp: "/sign-up",
  verifyEmail: "/verify-email",
  forgotPassword: "/forgot-password",
  resetPassword: "/reset-password",
  chooseOrg: "/choose-org",
  noOrg: "/no-org",
};

/** Props every authentication screen takes. */
export type AuthScreenProps = {
  /** Where the product mounts auth.handler. Defaults to "/api/auth". */
  authBasePath?: string;
  /** Where people go after signing in, when no page asked for it. Defaults to "/". */
  afterSignInPath?: string;
  /** Where the product mounts the other screens, when not at the defaults. */
  paths?: Partial<AuthScreenPaths>;
};

const clients = new Map<string, ReturnType<typeof createAuthClient>>();

export function authClient(basePath = "/api/auth") {
  let client = clients.get(basePath);
  if (!client) {
    client = createAuthClient({ basePath });
    clients.set(basePath, client);
  }
  return client;
}

export function screenPaths(props: AuthScreenProps): AuthScreenPaths {
  return { ...DEFAULT_PATHS, ...props.paths };
}

/** Only same-origin paths, so a crafted link can't send people to another site after signing in. */
export function safePath(path: string | null | undefined, fallback: string): string {
  return sameOriginPath(path) ?? fallback;
}

export function searchParam(name: string): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(name);
}

type AuthError =
  | { code?: string | undefined; status?: number | undefined; message?: string | undefined }
  | null
  | undefined;

/** A message people can act on, for each error the authentication API returns. */
export function errorMessage(error: AuthError): string {
  switch (error?.code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return "The email or password isn't right.";
    case "EMAIL_NOT_VERIFIED":
      return "Verify your email address first. We've sent you a new link.";
    case "TOO_MANY_ATTEMPTS":
      return "Too many failed attempts. Wait 15 minutes, then try again.";
    case "PASSWORD_TOO_SHORT":
      return "Use at least 12 characters.";
    case "PASSWORD_TOO_LONG":
      return "Use at most 128 characters.";
    case "PASSWORD_TOO_COMMON":
      return "That password is too common. Choose a different one.";
    case "INVALID_TOKEN":
    case "TOKEN_EXPIRED":
      return "This link has expired or was already used. Ask for a new one.";
    case "SIGN_UP_DISABLED":
      return "Sign-up needs an invitation. Ask your administrator to invite you.";
    case "SSO_REQUIRED":
      return "Your organization requires single sign-on. Continue with SSO.";
    case "account_not_linked":
      return "Verify your email address, or sign in with your password, before using this provider.";
    case "signup_disabled":
      return "Sign-up needs an invitation. Ask your administrator to invite you.";
    case "email_not_verified":
      return "This provider hasn't verified your email address. Verify it there, or sign up another way.";
    case "unable_to_create_session":
      return "Verify your email address first. Check your inbox for a link.";
    case "access_denied":
      return "Sign-in was cancelled.";
  }
  if (error?.status === 429) return "Too many attempts. Wait a minute, then try again.";
  return "Something went wrong. Try again.";
}
