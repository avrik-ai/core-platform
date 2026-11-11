/**
 * Feature 009's licensing for a console (contracts/server.md, "createConsole()"): License and modules' routes on
 * feature 003's apiHandler, and `cp.licensing`, the installation-level functions billing systems and schedulers call.
 * They take no Access, and their actor is `system`.
 */
import "server-only";

import { internalsOf } from "../auth/internals";
import { matchRoute } from "../authz/internals";
import type { CorePlatformDirectory } from "../directory/create-directory";
import { directoryInternalsOf } from "../directory/internals";
import { type Grant, grantEntitlement, listGrants, revokeEntitlement } from "./grants";
import { type LicensingInternals, registerLicensing } from "./internals";
import { sendNotices } from "./notices";
import { installationIdOf } from "./org-licensing";
import { registerRoutes } from "./routes";

export type LicensingOptions = {
  /** Default true. False hides the key controls and refuses key changes, for hosted installs (FR-038). */
  keys?: boolean;
};

export type CorePlatformLicensing = {
  /** Grants a module to an org, or changes its grant: an upsert by org and module, so it's repeatable (FR-010). */
  grant(input: {
    orgId: string;
    moduleId: string;
    limits?: { seats?: number; apps?: number };
    endsAt?: Date | null;
    graceDays?: number;
    readOnlyDays?: number;
  }): Promise<void>;
  revoke(input: { orgId: string; moduleId: string }): Promise<void>;
  list(input?: { orgId?: string }): Promise<Grant[]>;
  /** Sends the license notice emails that are due. Run it daily (research R10). */
  sendNotices(input?: { now?: Date }): Promise<{ sent: number; failed: number }>;
  installationId(): Promise<string>;
};

const GROUP = "/license";

export function createCorePlatformLicensing(
  directory: CorePlatformDirectory,
  options: LicensingOptions = {},
): CorePlatformLicensing {
  const directoryInternals = directoryInternalsOf(directory);
  const auth003 = internalsOf(directory.auth);
  const internals: LicensingInternals = { directory: directoryInternals, keys: options.keys ?? true, routes: [] };
  registerLicensing(directory.auth, internals);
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
      console.error("[core-platform] license route failed", error instanceof Error ? error.message : error);
      return Response.json({ error: "internal" }, { status: 500, headers: { "cache-control": "no-store" } });
    }
  };
  auth003.parts.apiRoutes.push({ method: "*", path: GROUP, handle });
  auth003.parts.apiRoutes.push({ method: "*", path: `${GROUP}/*`, handle });

  const knownModule = (moduleId: string) => directoryInternals.modules.has(moduleId);
  const db = directoryInternals.db;
  return {
    async grant(input) {
      await grantEntitlement(db, input, { knownModule });
    },
    async revoke(input) {
      await revokeEntitlement(db, input);
    },
    list: (input) => listGrants(db, input),
    sendNotices: (input) => sendNotices(directoryInternals, input),
    installationId: () => installationIdOf(db),
  };
}
