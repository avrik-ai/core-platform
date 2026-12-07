/**
 * The reference console (feature 007, research R16): the only real code a product writes. Everything else in this
 * folder is a thin re-export of what createConsole returns (contracts/console.md, "The product's files").
 */
import "server-only";

import { corePlatformPoolOptions, watchPool } from "@avrik-ai/core-platform/db";
import { identityProviders, identityProvidersFromEnvironment } from "@avrik-ai/core-platform/identity";
import {
  consoleMailer,
  createConsole,
  ipAddressFromEnvironment,
  signInFromEnvironment,
  simulatedAwsProvider,
} from "@avrik-ai/core-platform/server";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { exampleBrand } from "./brand";
import { secondBrand } from "./brand/second";
import { exampleModules } from "./modules";
import { setting } from "./settings";
import { dnsFileResolver } from "./testing/dns-file";

/**
 * Cloud accounts (feature 006) with the simulated provider, which needs no AWS account. It refuses production builds
 * unless CORE_PLATFORM_ALLOW_SIMULATED_CLOUD=1, as the end-to-end tests and `docker compose` set; without it the console
 * still lists cloud accounts but refuses new connections. A real product passes awsProvider() (docs/cloud.md).
 */
const simulatedCloud = process.env.NODE_ENV !== "production" || process.env.CORE_PLATFORM_ALLOW_SIMULATED_CLOUD === "1";

export const cp = createConsole({
  // CONSOLE_BRAND=second runs the console in a second brand, for the brand tests (tasks.md T061).
  brand: process.env.CONSOLE_BRAND === "second" ? secondBrand : exampleBrand,
  landing: () => import("./landing"),
  modules: exampleModules,
  database: drizzle(watchPool(new pg.Pool(corePlatformPoolOptions(setting("DATABASE_URL"))))),
  auth: {
    baseURL: setting("CORE_PLATFORM_BASE_URL"),
    secret: setting("CORE_PLATFORM_AUTH_SECRET"),
    // Logs sign-in links, so a production build sends only with CORE_PLATFORM_ALLOW_CONSOLE_MAILER=1, as the tests and
    // `docker compose` set. A real product passes sesMailer() (docs/directory.md).
    mailer: consoleMailer({ file: process.env.CORE_PLATFORM_MAIL_FILE }),
    selfSignUp: process.env.CORE_PLATFORM_SELF_SIGN_UP === "true",
    // CORE_PLATFORM_SIGN_IN_METHODS and each provider's CORE_PLATFORM_<PROVIDER>_* settings (docs/auth.md).
    ...signInFromEnvironment(),
    trustedOrigins: process.env.CORE_PLATFORM_TRUSTED_ORIGINS?.split(",").filter(Boolean) ?? [],
    // CORE_PLATFORM_IP_HEADERS or CORE_PLATFORM_TRUSTED_PROXIES: where the proxy in front puts the client's address.
    ...ipAddressFromEnvironment(),
  },
  directory: { orgs: { allowCreation: process.env.ALLOW_ORG_CREATION === "1" } },
  // Single sign-on and SCIM (docs/identity-providers.md). CORE_PLATFORM_SSO=off and CORE_PLATFORM_SCIM=off turn each off.
  extensions: identityProviders({
    ...identityProvidersFromEnvironment(),
    // The end-to-end tests have no real DNS to publish domain verification records in. A product leaves this out.
    ...(process.env.CONSOLE_E2E === "1" && process.env.CONSOLE_E2E_DNS_FILE
      ? { resolveTxt: dnsFileResolver(process.env.CONSOLE_E2E_DNS_FILE) }
      : {}),
  }),
  cloud: { providers: simulatedCloud ? [simulatedAwsProvider()] : [] },
  reservedPaths: ["brand"],
});
