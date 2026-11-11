/**
 * State shared by the authorization modules. Products only see the CorePlatformAuthz object; these internals are
 * looked up from it.
 */
import "server-only";

import type { CorePlatformDatabase } from "../../db/migrate";
import type { RouteApi } from "../api/describe";
import type { CorePlatformAuth } from "../auth/create-auth";
import type { RouteHandler } from "../auth/internals";
import type { ModuleAuthorization } from "./declarations";
import type { AuthzDefinition } from "./schema";
import type { SnapshotCache } from "./snapshot";

export type AuthzRoute = {
  method: string;
  /** A path under /authz, with ":name" segments, such as "/roles/:id". */
  path: string;
  handle: (request: Request, params: Record<string, string>) => Promise<Response>;
  /** The route's description for the API document (feature 008, research R8). */
  api?: RouteApi | undefined;
};

export type AuthzInternals = {
  auth: CorePlatformAuth;
  db: CorePlatformDatabase;
  definition: AuthzDefinition;
  modules: ModuleAuthorization[];
  cache: SnapshotCache;
  /** The built-in sync for this process: run once, by syncBuiltIns() or the first check. */
  synced: Promise<void> | null;
  routes: AuthzRoute[];
  /** For tests: called instead of loading a snapshot, to simulate unavailable data. */
  faults: { failSnapshot: number };
};

const registry = new WeakMap<object, AuthzInternals>();

export function registerAuthz(authz: object, internals: AuthzInternals) {
  registry.set(authz, internals);
}

export function authzInternalsOf(authz: object): AuthzInternals {
  const internals = registry.get(authz);
  if (!internals) throw new Error("Pass the object that createCorePlatformAuthz returned.");
  return internals;
}

/** Matches a request path against the routes, returning the route and its parameters. */
export function matchRoute(routes: AuthzRoute[], method: string, path: string) {
  const parts = path.split("/").filter(Boolean);
  let methodMismatch = false;
  for (const route of routes) {
    const pattern = route.path.split("/").filter(Boolean);
    if (pattern.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let matched = true;
    for (let i = 0; i < pattern.length; i++) {
      const segment = pattern[i] as string;
      const value = parts[i] as string;
      if (segment.startsWith(":")) params[segment.slice(1)] = decodeURIComponent(value);
      else if (segment !== value) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    if (route.method !== method) {
      methodMismatch = true;
      continue;
    }
    return { route, params };
  }
  return methodMismatch ? "method" : null;
}

export type { RouteHandler };
