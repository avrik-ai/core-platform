/**
 * createCorePlatformKeys (specs/008-api-keys-audit-packaging/contracts/server.md, "Setup"): service accounts and their
 * keys on top of features 003 to 005. It registers this feature's routes on feature 003's apiHandler, so products
 * create it in the module that creates the directory and mounts the handler. createConsole creates it for consoles.
 */
import "server-only";

import { mountRoutes } from "../api/mount";
import { internalsOf } from "../auth/internals";
import type { CorePlatformDirectory } from "../directory/create-directory";
import { directoryInternalsOf } from "../directory/internals";
import { type KeysInternals, registerKeys } from "./internals";
import { registerRoutes } from "./routes";

export type CorePlatformKeysOptions = {
  /** Where the product mounts ServiceAccountsScreen, for links in emails. Default "/admin/org/service-accounts". */
  paths?: { serviceAccounts?: string | undefined } | undefined;
};

export type CorePlatformKeys = { directory: CorePlatformDirectory };

export function createCorePlatformKeys(
  directory: CorePlatformDirectory,
  options: CorePlatformKeysOptions = {},
): CorePlatformKeys {
  const directoryInternals = directoryInternalsOf(directory);
  const auth003 = internalsOf(directory.auth);
  const internals: KeysInternals = {
    directory: directoryInternals,
    authz: directoryInternals.authz,
    db: directoryInternals.db,
    environment: directoryInternals.environment,
    screenPath: options.paths?.serviceAccounts ?? "/admin/org/service-accounts",
    routes: [],
  };
  const keys: CorePlatformKeys = { directory };
  registerKeys(keys, directory.auth, internals);
  registerRoutes(internals);
  mountRoutes(auth003.parts, {
    baseURL: auth003.environment.baseURL,
    groups: ["/service-accounts"],
    routes: internals.routes,
    tag: "service-accounts",
    label: "service account",
  });
  return keys;
}
