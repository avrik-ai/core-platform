/** The options of `identityProviders()`, and reading them from the environment (docs/identity-providers.md). */
import "server-only";

import { SignInConfigError } from "../auth/sign-in-methods";
import type { JsonWebKeySet } from "../license/keys";

export type IdentityProvidersOptions = {
  /** Single sign-on with SAML and OIDC. Default true. */
  sso?: boolean;
  /** SCIM provisioning of people and teams. Default true. */
  scim?: boolean;
  /**
   * Origins discovery, the connection test and sign-in may reach over plain http or at a private address, such as
   * `https://idp.corp.internal`. Without it, they reach only public https addresses.
   */
  trustedOrigins?: readonly string[];
  /** DNS TXT lookups for verifying domains, such as through a resolver of your own. Default: the system's. */
  resolveTxt?: (name: string) => Promise<string[][]>;
  /**
   * Makes single sign-on and SCIM a licensed feature of your product: license keys and grants name `feature` like a
   * module. Without it, every org can use them.
   */
  licensing?: { feature: string; publicKeys?: JsonWebKeySet };
};

type Environment = Record<string, string | undefined>;

const ON = new Set(["on", "true"]);
const OFF = new Set(["off", "false"]);

function toggle(env: Environment, name: string): boolean {
  const value = env[name]?.trim().toLowerCase();
  if (!value || ON.has(value)) return true;
  if (OFF.has(value)) return false;
  // Anything else stops the console: a switch someone meant to turn off mustn't stay on because of a typo.
  throw new SignInConfigError(`${name} must be "on" or "off" (docs/identity-providers.md).`);
}

function origins(env: Environment, name: string): string[] {
  const listed = (env[name] ?? "")
    .split(",")
    .map((value) => value.trim().replace(/\/$/, ""))
    .filter(Boolean);
  for (const value of listed) {
    const url = URL.canParse(value) ? new URL(value) : null;
    if (!url || !["http:", "https:"].includes(url.protocol) || url.origin !== value.toLowerCase()) {
      throw new SignInConfigError(
        `${name} takes origins separated by commas, such as https://idp.example.com, not "${value}".`,
      );
    }
  }
  return listed.map((value) => new URL(value).origin);
}

/**
 * The options from the environment, so each installation chooses without a code change:
 *
 * - `CORE_PLATFORM_SSO`: `on` (the default) or `off`.
 * - `CORE_PLATFORM_SCIM`: `on` (the default) or `off`.
 * - `CORE_PLATFORM_SSO_TRUSTED_ORIGINS`: `trustedOrigins`, separated by commas.
 *
 * Throws SignInConfigError, one line naming the setting, for a value it can't use.
 */
export function identityProvidersFromEnvironment(
  env: Environment = process.env,
): Required<Pick<IdentityProvidersOptions, "sso" | "scim" | "trustedOrigins">> {
  return {
    sso: toggle(env, "CORE_PLATFORM_SSO"),
    scim: toggle(env, "CORE_PLATFORM_SCIM"),
    trustedOrigins: origins(env, "CORE_PLATFORM_SSO_TRUSTED_ORIGINS"),
  };
}
