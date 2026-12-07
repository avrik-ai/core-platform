/** The product's console (feature 007, contracts/console.md): its brand, landing page and modules. */
import "server-only";

import { consoleMailer, createConsole } from "@avrik-ai/core-platform/server";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { consumerBrand } from "./brand";
import { extensions } from "./extensions";
import { reportsModule } from "./reports/module";

export const cp = createConsole({
  brand: consumerBrand,
  landing: () => import("./landing"),
  modules: [reportsModule],
  database: drizzle(new pg.Pool({ connectionString: process.env.DATABASE_URL ?? "postgres://localhost:9/none" })),
  auth: {
    baseURL: process.env.CORE_PLATFORM_BASE_URL ?? "http://localhost:3000",
    secret: process.env.CORE_PLATFORM_AUTH_SECRET ?? "consumer-console-secret-at-least-32-bytes",
    mailer: consoleMailer({}),
  },
  // Feature 009: keys stay on; a hosted install would pass { keys: false }.
  licensing: { keys: true },
  extensions,
});
