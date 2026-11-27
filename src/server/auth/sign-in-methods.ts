/**
 * Which ways of signing in an installation offers (docs/auth.md, "Sign-in methods"): email and password, and the social
 * providers. Each installation chooses, in code with `signIn.methods` or, for a console, in environment settings read by
 * `signInFromEnvironment`. Without a choice, email is on, with any provider whose credentials are given, as before.
 */
import "server-only";

import type { AppleOptions } from "./apple";

export const SIGN_IN_METHODS = ["email", "google", "apple", "microsoft", "linkedin", "github"] as const;
export type SignInMethod = (typeof SIGN_IN_METHODS)[number];
export type SocialProviderId = Exclude<SignInMethod, "email">;
export const SOCIAL_PROVIDER_IDS = SIGN_IN_METHODS.filter((method): method is SocialProviderId => method !== "email");

export type SocialProvidersOptions = {
  google?: { clientId: string; clientSecret: string };
  /** Apple makes its client secret from these (apple.ts). */
  apple?: AppleOptions;
  microsoft?: { clientId: string; clientSecret: string; tenantId?: string };
  linkedin?: { clientId: string; clientSecret: string };
  github?: { clientId: string; clientSecret: string };
};

export type SignInOptions = {
  /** The methods to offer. Defaults to email and every provider in `socialProviders`. */
  methods?: readonly SignInMethod[];
};

/** A sign-in setting that can't be used. Its message is one line saying what to change. */
export class SignInConfigError extends Error {
  override name = "SignInConfigError";
}

export type ResolvedSignIn = {
  methods: SignInMethod[];
  /** Only the enabled providers' credentials. */
  socialProviders: SocialProvidersOptions;
};

const known = (value: string): value is SignInMethod => (SIGN_IN_METHODS as readonly string[]).includes(value);

/**
 * The methods an installation offers, checked: at least one, each known, and every chosen provider configured. A
 * provider configured but not chosen is left out, with a warning.
 */
export function resolveSignIn(
  signIn: SignInOptions | undefined,
  socialProviders: SocialProvidersOptions = {},
  warn: (line: string) => void = (line) => console.warn(line),
): ResolvedSignIn {
  const configured = SOCIAL_PROVIDER_IDS.filter((id) => Boolean(socialProviders[id]));
  const methods: SignInMethod[] = signIn?.methods ? [...signIn.methods] : ["email", ...configured];
  if (methods.length === 0) {
    throw new SignInConfigError(
      `No sign-in method is on. Choose at least one of ${SIGN_IN_METHODS.join(", ")} (docs/auth.md).`,
    );
  }
  for (const method of methods as string[]) {
    if (!known(method)) {
      throw new SignInConfigError(
        `"${method}" isn't a sign-in method core-platform offers. Choose from ${SIGN_IN_METHODS.join(", ")}.`,
      );
    }
  }
  const chosen = new Set(methods);
  for (const id of SOCIAL_PROVIDER_IDS) {
    if (chosen.has(id) && !socialProviders[id]) {
      throw new SignInConfigError(`Sign-in with ${id} is chosen, but its credentials aren't set (docs/auth.md).`);
    }
  }
  const enabled: SocialProvidersOptions = {};
  for (const id of configured) {
    if (chosen.has(id)) Object.assign(enabled, { [id]: socialProviders[id] });
    else
      warn(
        `[core-platform] auth: credentials for ${id} are set but ${id} isn't a chosen sign-in method; ignoring them.`,
      );
  }
  // In the fixed order, whatever order they were given in, without repeats.
  return { methods: SIGN_IN_METHODS.filter((method) => chosen.has(method)), socialProviders: enabled };
}

type Environment = Record<string, string | undefined>;

const PROVIDER_SETTINGS: Record<
  SocialProviderId,
  { name: string; settings: string[]; optional?: string[]; oneOf?: string[] }
> = {
  google: { name: "GOOGLE", settings: ["CLIENT_ID", "CLIENT_SECRET"] },
  // The private key inline or as a file; the Services ID is the client ID.
  apple: {
    name: "APPLE",
    settings: ["CLIENT_ID", "TEAM_ID", "KEY_ID"],
    oneOf: ["PRIVATE_KEY", "PRIVATE_KEY_FILE"],
    optional: ["APP_BUNDLE_ID"],
  },
  microsoft: { name: "MICROSOFT", settings: ["CLIENT_ID", "CLIENT_SECRET"], optional: ["TENANT_ID"] },
  linkedin: { name: "LINKEDIN", settings: ["CLIENT_ID", "CLIENT_SECRET"] },
  github: { name: "GITHUB", settings: ["CLIENT_ID", "CLIENT_SECRET"] },
};

/**
 * The sign-in settings from the environment, for a console's auth options:
 *
 * - `CORE_PLATFORM_SIGN_IN_METHODS`: the methods, separated by commas, such as `email,google,microsoft`. Unset, email
 *   and every provider with credentials are on.
 * - Each provider's credentials: `CORE_PLATFORM_GOOGLE_CLIENT_ID` and `CORE_PLATFORM_GOOGLE_CLIENT_SECRET`,
 *   `CORE_PLATFORM_MICROSOFT_…` (with `_TENANT_ID`, default `common`), `CORE_PLATFORM_LINKEDIN_…`,
 *   `CORE_PLATFORM_GITHUB_…`, and for Apple `CORE_PLATFORM_APPLE_CLIENT_ID` (the Services ID), `_TEAM_ID`, `_KEY_ID`
 *   and `_PRIVATE_KEY` or `_PRIVATE_KEY_FILE`, with `_APP_BUNDLE_ID` optional.
 *
 * Throws SignInConfigError, one line naming the setting, for a chosen provider missing one, or a provider with only
 * some of its settings.
 */
export function signInFromEnvironment(env: Environment = process.env): {
  signIn: SignInOptions;
  socialProviders: SocialProvidersOptions;
} {
  const listed = env.CORE_PLATFORM_SIGN_IN_METHODS;
  const methods =
    listed === undefined
      ? undefined
      : listed
          .split(",")
          .map((method) => method.trim().toLowerCase())
          .filter(Boolean);
  const socialProviders: SocialProvidersOptions = {};
  for (const id of SOCIAL_PROVIDER_IDS) {
    const { name, settings, optional = [], oneOf = [] } = PROVIDER_SETTINGS[id];
    const value = (setting: string) => env[`CORE_PLATFORM_${name}_${setting}`]?.trim() || undefined;
    const present = [...settings, ...oneOf].filter((setting) => value(setting));
    const wanted = methods?.includes(id) ?? false;
    if (present.length === 0 && !wanted) continue;
    const missing = settings.find((setting) => !value(setting));
    const otherwise = wanted ? "" : ", or none of its settings";
    if (missing) throw new SignInConfigError(`Sign-in with ${id} needs CORE_PLATFORM_${name}_${missing}${otherwise}.`);
    if (oneOf.length > 0 && !oneOf.some((setting) => value(setting))) {
      throw new SignInConfigError(
        `Sign-in with ${id} needs ${oneOf.map((setting) => `CORE_PLATFORM_${name}_${setting}`).join(" or ")}${otherwise}.`,
      );
    }
    const entry: Record<string, string> = {};
    for (const setting of [...settings, ...oneOf, ...optional]) {
      const found = value(setting);
      if (found) entry[camel(setting)] = found;
    }
    Object.assign(socialProviders, { [id]: entry });
  }
  return { signIn: methods === undefined ? {} : { methods: methods as SignInMethod[] }, socialProviders };
}

function camel(setting: string): string {
  return setting.toLowerCase().replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}
