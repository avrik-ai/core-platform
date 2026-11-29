/**
 * A standalone console with the notes module alone (feature 007, SC-003): the same module, unchanged, as in the
 * reference console's host. Tests run the same `@notes` suite against both (CONSOLE=standalone).
 */
import "server-only";

import { corePlatformPoolOptions, watchPool } from "@avrik-ai/core-platform/db";
import { consoleMailer, createConsole, ipAddressFromEnvironment } from "@avrik-ai/core-platform/server";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { exampleBrand } from "../console/brand";
import { setting } from "../console/settings";
import { notesModule } from "../modules/notes";

export const cp = createConsole({
  brand: exampleBrand,
  landing: () => import("../console/landing"),
  modules: [notesModule],
  database: drizzle(watchPool(new pg.Pool(corePlatformPoolOptions(setting("DATABASE_URL"))))),
  auth: {
    baseURL: setting("CORE_PLATFORM_BASE_URL"),
    secret: setting("CORE_PLATFORM_AUTH_SECRET"),
    mailer: consoleMailer({ file: process.env.CORE_PLATFORM_MAIL_FILE }),
    trustedOrigins: process.env.CORE_PLATFORM_TRUSTED_ORIGINS?.split(",").filter(Boolean) ?? [],
    ...ipAddressFromEnvironment(),
  },
  reservedPaths: ["brand"],
});
