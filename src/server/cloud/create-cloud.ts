/**
 * createCorePlatformCloud (specs/006-cloud-accounts/contracts/server-cloud.md, "Setting up"): cloud accounts on top of
 * features 003 to 005. It registers this feature's routes on feature 003's apiHandler, so products create it in the
 * module that creates the directory and mounts the handler.
 */
import "server-only";

import { internalsOf } from "../auth/internals";
import { matchRoute } from "../authz/internals";
import type { CorePlatformDirectory } from "../directory/create-directory";
import { directoryInternalsOf } from "../directory/internals";
import { type CloudInternals, modulesUsingCloud, registerCloud } from "./internals";
import { type CloudProvider, CloudSetupError, implementationOf } from "./providers/provider";
import { registerRoutes } from "./routes";

export type CorePlatformCloudOptions = {
  /** At most one provider per id. With none, starting a connection is refused (FR-026). */
  providers: CloudProvider[];
  /** Temporary access lifetime in seconds: default 900, at most 3600 (FR-014). */
  accessDuration?: number | undefined;
  /**
   * Where the product mounts CloudAccountsScreen, for links in emails. Defaults to "/admin/cloud/accounts". "{org}" is
   * replaced with the org's slug, as in createConsole's "/{org}/admin/cloud/accounts".
   */
  paths?: { accounts?: string | undefined } | undefined;
};

export type CorePlatformCloud = {
  directory: CorePlatformDirectory;
  /** The configured providers, whether each is simulated, and whether it offers one-click links. */
  providers: { id: "aws"; simulated: boolean; oneClick: boolean }[];
};

export { type CloudConnectErrorCode, CloudConnectionError, CloudUnavailableError } from "./errors";
export { CloudSetupError };

/** The route group this feature serves under /api/core-platform/v1 (contracts/http.md). */
const GROUP = "/cloud";

export function createCorePlatformCloud(
  directory: CorePlatformDirectory,
  options: CorePlatformCloudOptions,
): CorePlatformCloud {
  const directoryInternals = directoryInternalsOf(directory);
  const auth003 = internalsOf(directory.auth);
  const ids = new Set<string>();
  for (const provider of options.providers) {
    if (ids.has(provider.id)) throw new CloudSetupError(`two providers have the id "${provider.id}"`);
    ids.add(provider.id);
  }
  const accessDuration = options.accessDuration ?? 900;
  if (!Number.isInteger(accessDuration) || accessDuration < 900 || accessDuration > 3600) {
    throw new CloudSetupError("accessDuration must be a whole number of seconds from 900 to 3600");
  }
  const first = options.providers[0];
  const provider = first ? implementationOf(first) : null;
  const internals: CloudInternals = {
    directory: directoryInternals,
    authz: directoryInternals.authz,
    db: directoryInternals.db,
    environment: directoryInternals.environment,
    provider,
    accessDuration,
    accountsPath: options.paths?.accounts ?? "/admin/cloud/accounts",
    modules: modulesUsingCloud(directoryInternals, directoryInternals.authz),
    cache: new Map(),
    background: new Set(),
    routes: [],
  };
  const cloud: CorePlatformCloud = {
    directory,
    providers: provider ? [{ id: provider.id, simulated: provider.simulated, oneClick: provider.oneClick }] : [],
  };
  registerCloud(cloud, directory.auth, internals);
  registerRoutes(internals);

  const prefix = new URL("/api/core-platform/v1", auth003.environment.baseURL).pathname;
  const handle = async (request: Request) => {
    const path = new URL(request.url).pathname.slice(prefix.length) || "/";
    const match = matchRoute(internals.routes, request.method, path);
    if (match === "method") return Response.json({ error: "method_not_allowed" }, { status: 405 });
    if (!match) return Response.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
    try {
      const response = await match.route.handle(request, match.params);
      if (!response.headers.has("cache-control")) response.headers.set("cache-control", "no-store");
      return response;
    } catch (error) {
      console.error("[core-platform] cloud route failed", error instanceof Error ? error.message : error);
      return Response.json({ error: "internal" }, { status: 500, headers: { "cache-control": "no-store" } });
    }
  };
  auth003.parts.apiRoutes.push({ method: "*", path: GROUP, handle });
  auth003.parts.apiRoutes.push({ method: "*", path: `${GROUP}/*`, handle });
  return cloud;
}
