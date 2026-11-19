/**
 * State shared by feature 005's modules. Products only see the CorePlatformDirectory object; these internals are
 * looked up from it.
 */
import type { OrgMode } from "./org-mode";
import "server-only";

import type { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import type { CorePlatformAuth } from "../auth/create-auth";
import type { AuthEnvironment } from "../auth/internals";
import type { AuthzInternals, AuthzRoute } from "../authz/internals";
import type { AppModuleCloud } from "./create-directory";

export type AppModuleSettings = {
  label: string;
  schema: z.ZodObject;
  defaults: Record<string, unknown>;
  visibility: "managers" | "readers";
};

/** A module as Apps see it: every non-platform module the console provides (research R9). */
export type AppModuleInfo = {
  id: string;
  label: string;
  description: string;
  licensed: boolean;
  settings: AppModuleSettings | null;
  /** How the module uses cloud accounts (feature 006); null when it doesn't. */
  cloud: AppModuleCloud | null;
};

export type DirectoryInternals = {
  auth: CorePlatformAuth;
  authz: AuthzInternals;
  db: CorePlatformDatabase;
  environment: AuthEnvironment;
  modules: Map<string, AppModuleInfo>;
  /** Feature 013: single-org or multi-org. */
  orgMode: OrgMode;
  /** People may create orgs: a multi-org installation that allows it. */
  allowOrgCreation: boolean;
  /** `orgs.allowCreation` was set, even if the mode ignores it; start warns. */
  allowCreationRequested: boolean;
  invitationPath: string;
  /** Feature 007: slugs that would shadow the console's own addresses. */
  reservedSlugs: { org: ReadonlySet<string>; app: ReadonlySet<string> };
  /** Feature 007: org accent colors are allowed, checked against these backgrounds. */
  orgCustomization: { backgrounds: { light: string; dark: string } } | null;
  routes: AuthzRoute[];
};

const registry = new WeakMap<object, DirectoryInternals>();

export function registerDirectory(directory: object, internals: DirectoryInternals) {
  registry.set(directory, internals);
}

export function directoryInternalsOf(directory: object): DirectoryInternals {
  const internals = registry.get(directory);
  if (!internals) throw new Error("Pass the object that createCorePlatformDirectory returned.");
  return internals;
}

/** The directory set up for an auth object, for functions that only get an Access or identity. */
const byAuth = new WeakMap<object, DirectoryInternals>();

export function registerForAuth(auth: object, internals: DirectoryInternals) {
  byAuth.set(auth, internals);
}

export function directoryForAuth(auth: object): DirectoryInternals {
  const internals = byAuth.get(auth);
  if (!internals) throw new Error("createCorePlatformDirectory hasn't been called for this auth object.");
  return internals;
}
