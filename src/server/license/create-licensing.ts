/**
 * Feature 009's licensing for a console (contracts/server.md, "createConsole()"): License and modules' routes on
 * feature 003's apiHandler, and `cp.licensing`, the installation-level functions billing systems and schedulers call.
 * They take no Access, and their actor is `system`.
 */
import "server-only";

import { mountRoutes } from "../api/mount";
import { internalsOf } from "../auth/internals";
import type { CorePlatformDirectory } from "../directory/create-directory";
import { directoryInternalsOf } from "../directory/internals";
import { type Grant, grantEntitlement, listGrants, revokeEntitlement } from "./grants";
import { type LicensingInternals, registerLicensing } from "./internals";
import { type JsonWebKeySet, trustLicenseKeys } from "./keys";
import { sendNotices } from "./notices";
import { installationIdOf } from "./org-licensing";
import { registerRoutes } from "./routes";

export type LicensingOptions = {
  /** Default true. False hides the key controls and refuses key changes, for hosted installs (FR-038). */
  keys?: boolean;
  /**
   * The public keys the product's license keys are signed with, a JWK set of Ed25519 keys. core-platform carries
   * none, so without them only billing grants license paid modules. Extensions add their own.
   */
  publicKeys?: JsonWebKeySet;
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
  if (options.publicKeys !== undefined) trustLicenseKeys(options.publicKeys, "licensing.publicKeys");
  const directoryInternals = directoryInternalsOf(directory);
  const auth003 = internalsOf(directory.auth);
  const internals: LicensingInternals = { directory: directoryInternals, keys: options.keys ?? true, routes: [] };
  registerLicensing(directory.auth, internals);
  registerRoutes(internals);

  mountRoutes(auth003.parts, {
    baseURL: auth003.environment.baseURL,
    groups: [GROUP],
    routes: internals.routes,
    tag: "license",
    label: "license",
  });

  // Paid modules, and extensions' licensed features, which keys and grants name like modules (feature 012, R10).
  const features = new Set(auth003.environment.extensions.flatMap((extension) => extension.feature ?? []));
  const knownModule = (moduleId: string) => directoryInternals.modules.has(moduleId) || features.has(moduleId);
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
