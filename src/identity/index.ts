/**
 * `@avrik-ai/core-platform/identity`: single sign-on with SAML and OIDC, and SCIM provisioning, for consoles that want
 * them (docs/identity-providers.md). It's an entry of its own because it needs `@better-auth/sso` and
 * `@better-auth/scim`, which a console without it doesn't install.
 *
 * ```ts
 * createConsole({ modules, extensions: [...identityProviders(identityProvidersFromEnvironment())], ... });
 * ```
 */
import "server-only";

export { identityProviders } from "../server/identity/extension";
export { type IdentityProvidersOptions, identityProvidersFromEnvironment } from "../server/identity/options";
