/**
 * The API document covers exactly what consoles serve (feature 008, task T041, FR-025, SC-009): every served route has
 * a description, the committed src/api/openapi.json is generated from them, and every console serves it without a
 * credential.
 */

import { describe, expect, it } from "vitest";

import { buildDocument, openApiPath } from "../../../scripts/openapi-document.ts";
import { identityProviders } from "../../../src/identity/index.ts";
import { describedRoutes } from "../../../src/server/api/describe.ts";
import { createTestConsole } from "../console/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { apiCall } from "./call.ts";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const committed = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../src/api/openapi.json"), "utf8")) as {
  info: { version: string };
  paths: Record<string, Record<string, unknown>>;
};

describe("the API document", () => {
  const database = migratedDatabase();

  it("describes every route a console serves", () => {
    const { cp } = createTestConsole(database());
    const routes = describedRoutes(cp.auth);
    expect(routes.filter((route) => !route.api).map((route) => `${route.method} ${route.path}`)).toEqual([]);
  });

  it("lists exactly the routes a console with every feature serves", () => {
    const { cp } = createTestConsole(database(), undefined, { cloud: true, extensions: identityProviders() });
    const served = describedRoutes(cp.auth)
      .map((route) => `${route.method.toLowerCase()} ${openApiPath(route.path)}`)
      .sort();
    const documented = Object.entries(committed.paths)
      .flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method} ${path}`))
      .sort();
    expect(documented).toEqual(served);
  });

  it("is what the route descriptions generate", () => {
    const { cp } = createTestConsole(database(), undefined, { cloud: true, extensions: identityProviders() });
    const { document } = buildDocument(describedRoutes(cp.auth), committed.info.version);
    expect(JSON.parse(JSON.stringify(document))).toEqual(committed);
  });

  it("is served at /openapi.json without a credential", async () => {
    const { cp } = createTestConsole(database());
    const { status, body, response } = await apiCall(cp.auth, "GET", "/openapi.json");
    expect(status).toBe(200);
    expect(body).toEqual(committed);
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
  });
});
