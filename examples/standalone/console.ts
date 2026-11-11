/**
 * A standalone console with the notes module alone (feature 007, SC-003): the same module, unchanged, as in the
 * reference console's host. Tests run the same `@notes` suite against both (CONSOLE=standalone).
 */
import "server-only";

import { consoleMailer, createConsole } from "@avrik/core-platform/server";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { exampleBrand } from "../console/brand";
import { notesModule } from "../modules/notes";

export const cp = createConsole({
  brand: exampleBrand,
  landing: () => import("../console/landing"),
  modules: [notesModule],
  database: drizzle(
    new pg.Pool({
      connectionString: process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/core_platform",
    }),
  ),
  auth: {
    baseURL: process.env.CORE_PLATFORM_BASE_URL ?? "http://localhost:3200",
    secret: process.env.CORE_PLATFORM_AUTH_SECRET ?? "reference-console-secret-at-least-32-bytes",
    mailer: consoleMailer({ file: process.env.CORE_PLATFORM_MAIL_FILE }),
    trustedOrigins: process.env.CORE_PLATFORM_TRUSTED_ORIGINS?.split(",").filter(Boolean) ?? [],
  },
  reservedPaths: ["brand"],
});
