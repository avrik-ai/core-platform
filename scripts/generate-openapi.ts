/**
 * Writes the versioned API's OpenAPI document and the typed client's types (feature 008, research R8, R14):
 * - src/api/openapi.json, which consoles serve at /api/core-platform/v1/openapi.json and each release publishes;
 * - src/api/openapi.d.ts, the `paths` and `components` types ./api's client is typed by.
 *
 * It builds a console with every feature, the same set as the consumer test, and reads every route's description.
 * Nothing connects to a database. A route without a description fails it, unless --allow-missing.
 *
 * Usage: tsx --conditions=react-server scripts/generate-openapi.ts [--check] [--allow-missing]
 */

import { drizzle } from "drizzle-orm/node-postgres";
import openapiTS, { astToString } from "openapi-typescript";
import pg from "pg";

import type { CorePlatformDatabase } from "../src/db/migrate.ts";
import { identityProviders } from "../src/identity/index.ts";
import { defineModule } from "../src/platform/module/define-module.ts";
import { describedRoutes } from "../src/server/api/describe.ts";
import { consoleMailer } from "../src/server/auth/mailer.ts";
import { simulatedAwsProvider } from "../src/server/cloud/providers/simulated.ts";
import { createConsole } from "../src/server/console/create-console.ts";
import { defineBrand } from "../src/ui/brand/define-brand.ts";
import { buildDocument } from "./openapi-document.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const check = process.argv.includes("--check");
const allowMissing = process.argv.includes("--allow-missing");

const page = async () => ({ default: () => null });

/** A console needs a module; modules add pages, not routes under /api/core-platform/v1. */
const placeholder = defineModule({
  authorization: {
    id: "placeholder",
    version: "1.0.0",
    label: "Placeholder",
    resourceTypes: { Item: { label: "Item", description: "An item." } },
    actions: {
      "placeholder:item:read": { label: "View items", description: "Open items.", resourceType: "Item", level: "read" },
    },
  },
  app: { id: "placeholder", label: "Placeholder", description: "A module for generating the API document." },
  icon: () => null,
  nav: [{ label: "Items", page: "items", action: "placeholder:item:read" }],
  pages: { items: { action: "placeholder:item:read", load: page } },
});

export function documentRoutes() {
  const cp = createConsole({
    brand: defineBrand({ name: "core-platform" }),
    landing: page,
    modules: [placeholder],
    database: drizzle(
      new pg.Pool({ connectionString: "postgres://unused@127.0.0.1:1/unused" }),
    ) as unknown as CorePlatformDatabase,
    auth: {
      baseURL: "http://localhost:3000",
      secret: "openapi-generation-only-not-a-real-secret",
      mailer: consoleMailer(),
    },
    cloud: { providers: [simulatedAwsProvider()] },
    extensions: identityProviders(),
  });
  return describedRoutes(cp.auth);
}

async function main() {
  const version = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).version as string;
  const { document, undescribed } = buildDocument(documentRoutes(), version);
  if (undescribed.length > 0 && !allowMissing) {
    console.error(`generate-openapi: ${undescribed.length} routes have no description:\n  ${undescribed.join("\n  ")}`);
    process.exit(1);
  }
  const json = `${JSON.stringify(document, null, 2)}\n`;
  const types = `${[
    "/**",
    " * Generated from openapi.json by scripts/generate-openapi.ts (feature 008). Don't edit; run pnpm api:generate.",
    " */",
    astToString(await openapiTS(JSON.parse(json))),
  ].join("\n")}`;
  const outputs: [string, string][] = [
    [resolve(root, "src/api/openapi.json"), json],
    [resolve(root, "src/api/openapi.d.ts"), types],
  ];
  if (check) {
    const stale = outputs.filter(([path, content]) => {
      try {
        return readFileSync(path, "utf8") !== content;
      } catch {
        return true;
      }
    });
    if (stale.length > 0) {
      console.error(`generate-openapi: out of date: ${stale.map(([path]) => path).join(", ")}. Run: pnpm api:generate`);
      process.exit(1);
    }
    console.log("generate-openapi: the API document and client types are up to date");
    return;
  }
  for (const [path, content] of outputs) writeFileSync(path, content);
  console.log(`generate-openapi: wrote ${outputs.length} files (${undescribed.length} undescribed routes)`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
