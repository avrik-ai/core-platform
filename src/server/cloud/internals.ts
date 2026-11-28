/**
 * State shared by feature 006's modules. Products only see the CorePlatformCloud object; these internals are looked up
 * from it, or from the auth object an Access belongs to.
 */
import "server-only";

import { after } from "next/server";

import type { CorePlatformDatabase } from "../../db/migrate";
import { CorePlatformAdminError } from "../auth/admin";
import type { AuthEnvironment } from "../auth/internals";
import { type Access, accessContext } from "../authz/access";
import type { AuthzInternals, AuthzRoute } from "../authz/internals";
import { cedarTypeOf } from "../authz/schema";
import type { AppModuleCloud } from "../directory/create-directory";
import type { DirectoryInternals } from "../directory/internals";
import { describeError } from "../shared/log-error";
import type { ProviderImplementation } from "./providers/provider";

/** A module that uses cloud accounts: its resource type, the actions on it, and the permissions it needs. */
export type CloudModule = {
  id: string;
  label: string;
  /** "demo::CloudAccount" */
  cedarType: string;
  actions: Set<string>;
  permissions: NonNullable<AppModuleCloud["aws"]>["permissions"];
};

/** Temporary access kept in memory for reuse (research R9). Never written anywhere. */
export type CachedAccess = {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  expiresAt: Date;
};

export type CloudInternals = {
  directory: DirectoryInternals;
  authz: AuthzInternals;
  db: CorePlatformDatabase;
  environment: AuthEnvironment;
  provider: ProviderImplementation | null;
  accessDuration: number;
  /** Where CloudAccountsScreen is mounted, for links in emails. */
  accountsPath: string;
  modules: Map<string, CloudModule>;
  /** Keyed by connection, principal, module and regions; at most CACHE_LIMIT entries. */
  cache: Map<string, CachedAccess>;
  /** Fire-and-forget checks, such as stale accounts found by the list (research R6). */
  background: Set<Promise<unknown>>;
  routes: AuthzRoute[];
};

export const CACHE_LIMIT = 1000;

const registry = new WeakMap<object, CloudInternals>();
const byAuth = new WeakMap<object, CloudInternals>();

export function registerCloud(cloud: object, auth: object, internals: CloudInternals) {
  registry.set(cloud, internals);
  byAuth.set(auth, internals);
}

export function cloudInternalsOf(cloud: object): CloudInternals {
  const internals = registry.get(cloud);
  if (!internals) throw new Error("Pass the object that createCorePlatformCloud returned.");
  return internals;
}

export function cloudOfAccess(access: Access): CloudInternals {
  const internals = byAuth.get(accessContext(access).internals.auth);
  if (!internals) throw new Error("createCorePlatformCloud hasn't been called for this auth object.");
  return internals;
}

/**
 * Runs work after the response, keeping a handle so tests can wait for it. Failures are logged, never thrown. In a
 * request, Next's after() runs it, which keeps a serverless function running until it ends rather than freezing it
 * mid-check (code review 2026-11-11, P1 #16). Outside one, such as a scheduled job or a test, it starts now.
 */
export function inBackground(internals: CloudInternals, work: () => Promise<unknown>) {
  const run = () => {
    const pending = work()
      .catch((error) => console.error("[core-platform] background cloud account check failed", describeError(error)))
      .finally(() => internals.background.delete(pending));
    internals.background.add(pending);
    return pending;
  };
  try {
    after(run);
  } catch {
    // after() throws outside a request scope.
    void run();
  }
}

/** Waits for background checks. For tests. */
export async function settleBackground(internals: CloudInternals) {
  while (internals.background.size > 0) await Promise.all([...internals.background]);
}

export function modulesUsingCloud(directory: DirectoryInternals, authz: AuthzInternals): Map<string, CloudModule> {
  const modules = new Map<string, CloudModule>();
  for (const info of directory.modules.values()) {
    if (!info.cloud) continue;
    const typeName = info.cloud.resourceType;
    const actions = [...authz.definition.actions.values()]
      .filter((action) => action.module === info.id && action.resourceTypes.includes(typeName))
      .map((action) => action.id);
    modules.set(info.id, {
      id: info.id,
      label: info.label,
      cedarType: cedarTypeOf(info.id, typeName),
      actions: new Set(actions),
      permissions: info.cloud.aws?.permissions ?? [],
    });
  }
  return modules;
}

export const notFound = () => new CorePlatformAdminError("not-found", "Not found");
