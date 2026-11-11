/**
 * State shared by feature 008's service account and key modules. Products only see the CorePlatformKeys object; these
 * internals are looked up from it, or from the auth object an Access belongs to.
 */
import "server-only";

import type { CorePlatformDatabase } from "../../db/migrate";
import type { AuthEnvironment } from "../auth/internals";
import type { AuthzInternals, AuthzRoute } from "../authz/internals";
import type { DirectoryInternals } from "../directory/internals";

export type KeysInternals = {
  directory: DirectoryInternals;
  authz: AuthzInternals;
  db: CorePlatformDatabase;
  environment: AuthEnvironment;
  /** Where ServiceAccountsScreen is mounted, for links in emails; "{org}" becomes the org's slug. */
  screenPath: string;
  routes: AuthzRoute[];
};

const registry = new WeakMap<object, KeysInternals>();
const byAuth = new WeakMap<object, KeysInternals>();

export function registerKeys(keys: object, auth: object, internals: KeysInternals) {
  registry.set(keys, internals);
  byAuth.set(auth, internals);
}

export function keysInternalsOf(keys: object): KeysInternals {
  const internals = registry.get(keys);
  if (!internals) throw new Error("Pass the object that createCorePlatformKeys returned.");
  return internals;
}

/** The keys internals for the auth object an Access was created from, or null when keys weren't set up. */
export function keysInternalsForAuth(auth: object): KeysInternals | null {
  return byAuth.get(auth) ?? null;
}
