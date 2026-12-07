/** Single sign-on and SCIM, as docs/identity-providers.md adds them. Replaces the console's extensions.ts. */
import { identityProviders, identityProvidersFromEnvironment } from "@avrik-ai/core-platform/identity";

export const extensions = [...identityProviders(identityProvidersFromEnvironment())];
