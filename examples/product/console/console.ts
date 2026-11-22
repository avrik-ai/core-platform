/**
 * The product's console (docs/console.md): its brand, landing page and modules. Every other file in this folder
 * re-exports what createConsole returns. The notes module stands in for the product's own module.
 */
import "server-only";

import { corePlatformPoolOptions, watchPool } from "@avrik-ai/core-platform/db";
import { consoleMailer, createConsole } from "@avrik-ai/core-platform/server";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { productBrand } from "./brand";
import { notesModule } from "./modules/notes";
import { setting } from "./settings";

export const cp = createConsole({
  brand: productBrand,
  landing: () => import("./landing"),
  modules: [notesModule],
  // Timeouts, and a listener so a dropped idle connection doesn't end the process (docs/database.md).
  database: drizzle(watchPool(new pg.Pool(corePlatformPoolOptions(setting("DATABASE_URL"))))),
  auth: {
    baseURL: setting("CORE_PLATFORM_BASE_URL"),
    secret: setting("CORE_PLATFORM_AUTH_SECRET"),
    // Sign-in links are printed to the console's log, which a production build allows only with
    // CORE_PLATFORM_ALLOW_CONSOLE_MAILER=1, as compose.yaml sets for local use. Use sesMailer() in production.
    mailer: consoleMailer(),
  },
  // Top-level folders in public/.
  reservedPaths: ["brand"],
});
