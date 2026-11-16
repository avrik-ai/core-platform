/**
 * Composing extensions (feature 012, research R1, R8 and R9): clashes between extensions, product modules and the
 * platform stop the console from starting, naming both sides. defineExtension has already checked each extension on
 * its own.
 */
import "server-only";

import { ExtensionDeclarationError } from "./errors";
import type { Extension } from "./types";

type Owner = string;

const GROUP_PATHS = { general: "general", organization: "org", security: "security" } as const;

/** Where an extension Admin item is served, relative to `/{org}/admin`: "security/sso", "org/domains". */
export function extensionAdminPath(item: Extension["admin"][number]): string {
  return `${GROUP_PATHS[item.group]}/${item.path}`;
}

function claim(seen: Map<string, Owner>, key: string, owner: Owner, what: string, extension: string) {
  const other = seen.get(key);
  if (other !== undefined && other !== owner) {
    throw new ExtensionDeclarationError(extension, `${what} is also declared by ${other}`);
  }
  seen.set(key, owner);
}

export type CompositionContext = {
  /** Product module ids, in the console. */
  moduleIds: string[];
  /** Paths of the platform's own Admin items, relative to `/{org}/admin`, such as "security/roles". */
  platformAdminPaths: string[];
};

/** Checks every extension against the others, the modules and the platform. */
export function checkExtensions(extensions: readonly Extension[], context: CompositionContext): void {
  const ids = new Map<string, Owner>();
  for (const id of context.moduleIds) ids.set(id, `the module "${id}"`);
  const providers = new Map<string, Owner>();
  const kinds = new Map<string, Owner>();
  const admin = new Map<string, Owner>();
  for (const path of context.platformAdminPaths) admin.set(path, "the platform");
  const dashboards = new Map<string, Owner>();
  for (const id of context.moduleIds) dashboards.set(id, `the module "${id}"`);
  const actions = new Map<string, Owner>();
  const features = new Map<string, Owner>();

  for (const extension of extensions) {
    const owner = `the extension "${extension.id}"`;
    claim(ids, extension.id, owner, `the id "${extension.id}"`, extension.id);
    for (const provider of extension.signIn.providers) {
      claim(providers, provider.id, owner, `the sign-in provider "${provider.id}"`, extension.id);
    }
    for (const kind of extension.ruleKinds)
      claim(kinds, kind.kind, owner, `the rule kind "${kind.kind}"`, extension.id);
    for (const item of extension.admin) {
      const path = extensionAdminPath(item);
      claim(admin, path, owner, `the Admin item ${path}`, extension.id);
    }
    for (const dashboard of extension.dashboards) {
      claim(dashboards, dashboard.id, owner, `the dashboard "${dashboard.id}"`, extension.id);
    }
    for (const action of Object.keys(extension.authorization.actions)) {
      claim(actions, action, owner, `the action "${action}"`, extension.id);
    }
    if (extension.feature) {
      if (context.moduleIds.includes(extension.feature)) {
        throw new ExtensionDeclarationError(
          extension.id,
          `the licensed feature "${extension.feature}" is also the module "${extension.feature}"`,
        );
      }
      claim(features, extension.feature, owner, `the licensed feature "${extension.feature}"`, extension.id);
    }
  }
}

/** Checks extension routes against the platform's described routes and each other's (research R9). */
export function checkExtensionRoutes(extensions: readonly Extension[], platformRoutes: string[]): void {
  const seen = new Map<string, Owner>();
  for (const route of platformRoutes) seen.set(route, "the platform");
  for (const extension of extensions) {
    for (const route of extension.routes) {
      const key = `${route.method.toUpperCase()} ${route.path}`;
      claim(seen, key, `the extension "${extension.id}"`, `the route ${key}`, extension.id);
    }
  }
}
