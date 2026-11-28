/**
 * Auth secrets published with core-platform's own compose files and examples, for running them locally. Anyone can
 * read them, so a production build refuses them unless `CORE_PLATFORM_ALLOW_DEVELOPMENT_SECRETS=1` says this is a
 * demonstration (docs/security.md).
 */
import "server-only";

import { developmentSecretsAllowed } from "../trust/keys";

const PUBLISHED_DEVELOPMENT_SECRETS = [
  "compose-console-secret-for-development-only",
  "example-product-secret-for-development-only",
  "example-product-development-secret-only",
  "reference-console-secret-at-least-32-bytes",
];

/** Why this secret can't be used here, or null. */
export function publishedSecretProblem(
  secret: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (!PUBLISHED_DEVELOPMENT_SECRETS.includes(secret) || developmentSecretsAllowed(env)) return null;
  return "`secret` is a development secret published with core-platform's examples, which anyone can read. Set your own. For a local demonstration only, set CORE_PLATFORM_ALLOW_DEVELOPMENT_SECRETS=1.";
}
