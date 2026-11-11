/**
 * Feature 009's internals (specs/009-licensing-paid-modules/plan.md): the licensing set up for a console, found from
 * an Access through the auth object, as the directory's are.
 */
import "server-only";

import type { AuthzRoute } from "../authz/internals";
import { type DirectoryInternals, directoryForAuth } from "../directory/internals";

export type LicensingInternals = {
  directory: DirectoryInternals;
  /** False on hosted installs, where billing grants entitlements and keys aren't accepted (FR-038). */
  keys: boolean;
  routes: AuthzRoute[];
};

const byAuth = new WeakMap<object, LicensingInternals>();

export function registerLicensing(auth: object, internals: LicensingInternals) {
  byAuth.set(auth, internals);
}

/** The licensing for an auth object. Without a console, keys are accepted and the directory's modules apply. */
export function licensingForAuth(auth: object): LicensingInternals {
  const registered = byAuth.get(auth);
  if (registered) return registered;
  const fallback: LicensingInternals = { directory: directoryForAuth(auth), keys: true, routes: [] };
  byAuth.set(auth, fallback);
  return fallback;
}
