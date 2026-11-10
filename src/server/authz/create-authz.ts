/**
 * createCorePlatformAuthz (contracts/server-authz.md, "Setting up"): combines the platform's and the modules'
 * declarations, and registers the authorization routes on feature 003's apiHandler under /authz.
 */
import "server-only";

import type { CorePlatformAuth } from "../auth/create-auth";
import { internalsOf } from "../auth/internals";
import { ensureReady } from "./access";
import type { ModuleAuthorization } from "./declarations";
import { configureSlots } from "./engine";
import { type AuthzInternals, matchRoute, registerAuthz } from "./internals";
import { registerRoutes } from "./routes";
import { type AuthzDefinition, buildDefinition } from "./schema";
import { SnapshotCache } from "./snapshot";

export type CorePlatformAuthzOptions = {
  /** The platform's own declaration is always included. */
  modules: ModuleAuthorization[];
  /** Max entries in each process's caches (research R8). Defaults: 200 orgs, 64 policy slices. */
  cache?: { orgs?: number; slices?: number };
};

export type CorePlatformAuthz = {
  auth: CorePlatformAuth;
  /** The combined definition, with labels, for products' own UIs. Never contains policies. */
  definition: AuthzDefinition;
  /**
   * Writes the built-in roles, permission sets and policies for these declarations (research R7). Idempotent and
   * advisory-locked. Run it as a deploy step after `core-platform migrate`; otherwise it runs on the first check.
   */
  syncBuiltIns(): Promise<void>;
};

export function createCorePlatformAuthz(auth: CorePlatformAuth, options: CorePlatformAuthzOptions): CorePlatformAuthz {
  const definition = buildDefinition(options.modules);
  const auth003 = internalsOf(auth);
  if (options.cache?.slices) configureSlots(options.cache.slices);
  const internals: AuthzInternals = {
    auth,
    db: auth003.environment.db,
    definition,
    modules: options.modules,
    cache: new SnapshotCache(options.cache?.orgs ?? 200),
    synced: null,
    routes: [],
    faults: { failSnapshot: 0 },
  };
  const authz: CorePlatformAuthz = {
    auth,
    definition,
    syncBuiltIns: () => ensureReady(internals),
  };
  registerAuthz(authz, internals);
  registerRoutes(internals);

  const prefix = new URL("/api/core-platform/v1/authz", auth003.environment.baseURL).pathname;
  auth003.parts.apiRoutes.push({
    method: "*",
    path: "/authz/*",
    handle: async (request) => {
      const path = new URL(request.url).pathname.slice(prefix.length) || "/";
      const match = matchRoute(internals.routes, request.method, path);
      if (match === "method") return Response.json({ error: "method_not_allowed" }, { status: 405 });
      if (!match)
        return Response.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
      try {
        const response = await match.route.handle(request, match.params);
        response.headers.set("cache-control", response.headers.get("cache-control") ?? "no-store");
        return response;
      } catch (error) {
        console.error("[core-platform] authorization route failed", error);
        return Response.json({ error: "internal" }, { status: 500, headers: { "cache-control": "no-store" } });
      }
    },
  });
  return authz;
}
