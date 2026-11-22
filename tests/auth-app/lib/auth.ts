import "server-only";

import { consoleMailer, createCorePlatformAuth } from "@avrik-ai/core-platform/server";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { testExtension } from "../../extensions/test-extension";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/core_platform";
const secret = process.env.CORE_PLATFORM_AUTH_SECRET ?? "test-app-secret-that-is-at-least-32-bytes-long";

/** How a product configures authentication (contracts/server-auth.md), with settings from the environment. */
export const auth = createCorePlatformAuth({
  db: drizzle(new pg.Pool({ connectionString: databaseUrl })),
  baseURL: process.env.CORE_PLATFORM_BASE_URL ?? "http://localhost:3100",
  secret,
  mailer: consoleMailer({ file: process.env.CORE_PLATFORM_MAIL_FILE }),
  selfSignUp: process.env.CORE_PLATFORM_SELF_SIGN_UP !== "false",
  trustedOrigins: process.env.CORE_PLATFORM_TRUSTED_ORIGINS?.split(",").filter(Boolean) ?? [],
  // Feature 012: the test extension and its sign-in provider, for tests/auth-e2e/extension-sign-in.spec.ts.
  extensions: process.env.CORE_PLATFORM_TEST_EXTENSIONS === "1" ? [testExtension] : [],
  socialProviders: process.env.CORE_PLATFORM_GITHUB_CLIENT_ID
    ? {
        github: {
          clientId: process.env.CORE_PLATFORM_GITHUB_CLIENT_ID,
          clientSecret: process.env.CORE_PLATFORM_GITHUB_CLIENT_SECRET ?? "",
        },
      }
    : {},
});
