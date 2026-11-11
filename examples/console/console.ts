/**
 * The reference console (feature 007, research R16): the only real code a product writes. Everything else in this
 * folder is a thin re-export of what createConsole returns (contracts/console.md, "The product's files").
 */
import "server-only";

import { consoleMailer, createConsole, simulatedAwsProvider } from "@avrik/core-platform/server";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { exampleBrand } from "./brand";
import { secondBrand } from "./brand/second";
import { exampleModules } from "./modules";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/core_platform";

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
  database: drizzle(new pg.Pool({ connectionString: databaseUrl })),
  auth: {
    baseURL: process.env.CORE_PLATFORM_BASE_URL ?? "http://localhost:3200",
    secret: process.env.CORE_PLATFORM_AUTH_SECRET ?? "reference-console-secret-at-least-32-bytes",
    mailer: consoleMailer({ file: process.env.CORE_PLATFORM_MAIL_FILE }),
    selfSignUp: process.env.CORE_PLATFORM_SELF_SIGN_UP === "true",
    trustedOrigins: process.env.CORE_PLATFORM_TRUSTED_ORIGINS?.split(",").filter(Boolean) ?? [],
  },
  directory: { orgs: { allowCreation: process.env.ALLOW_ORG_CREATION === "1" } },
  cloud: { providers: simulatedCloud ? [simulatedAwsProvider()] : [] },
  reservedPaths: ["brand"],
});
