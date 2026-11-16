/**
 * createCorePlatformAuthz (contracts/server-authz.md, "Setting up"): combines the platform's and the modules'
 * declarations, and registers the authorization routes on feature 003's apiHandler under /authz.
 */
import "server-only";

import { mountRoutes } from "../api/mount";
import type { CorePlatformAuth } from "../auth/create-auth";
import { internalsOf } from "../auth/internals";
import { ensureReady } from "./access";
import type { ModuleAuthorization } from "./declarations";
import { configureSlots } from "./engine";
import { type AuthzInternals, registerAuthz } from "./internals";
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
  const auth003 = internalsOf(auth);
  const definition = buildDefinition(options.modules, auth003.environment.extensions);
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

  mountRoutes(auth003.parts, {
    baseURL: auth003.environment.baseURL,
    groups: ["/authz"],
    under: "/authz",
    routes: internals.routes,
    tag: "authz",
    label: "authorization",
  });
  return authz;
}
