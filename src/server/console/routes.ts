/**
 * The console's route table (feature 007, research R4, data-model.md "Route table"). One list decides addresses, the
 * menus, breadcrumbs and the authorization matrix, so they can't drift apart.
 */
import type { OrgMode } from "../directory/org-mode";
import "server-only";

import {
  type CompiledAdminItem,
  type CompiledModulePage,
  ConsoleDeclarationError,
  type Module,
} from "../../platform/module/define-module";
import type { PathParams } from "../../platform/module/match";
import { pickMatch } from "../../platform/module/match";
import { extensionAdminPath } from "../extensions/compose";
import type { Extension, ExtensionAdminItem } from "../extensions/types";

export type SettingsItem = { label: string; path: string };

/** The Settings menu (contracts/shell.md): the person's own records, so no Cedar check (constitution Principle II). */
export const SETTINGS_MENU: readonly SettingsItem[] = [
  { label: "Profile", path: "profile" },
  { label: "Preferences", path: "preferences" },
  { label: "Account security", path: "security" },
  { label: "Personal API tokens", path: "tokens" },
  { label: "My access", path: "access" },
  { label: "Organization", path: "organization" },
];

export type AdminGroup = "General Settings" | "Organization" | "Security" | "Cloud Settings";
export type AdminItem = {
  group: AdminGroup;
  label: string;
  path: string;
  action: string;
  provided: boolean;
  /** Also allowed with this org-level action, for items whose own action applies to Apps (Apps: create, or manage one). */
  alternative?: string;
  /** Served only when the console is given that feature's options: `cloud` for feature 006's cloud accounts. */
  requires?: "cloud";
  /** Feature 012: an extension's Admin page, with its loader and what it shows without a license. */
  extension?: { id: string; feature: string | null; item: ExtensionAdminItem };
};

/** The optional platform features a console was given, which decide the Admin items it serves. */
export type ConsoleFeatures = { cloud?: boolean; extensions?: readonly Extension[]; orgMode?: OrgMode };

const EXTENSION_GROUPS = { general: "General Settings", organization: "Organization", security: "Security" } as const;

/** The Admin items extensions add to the platform's groups (feature 012, research R8). */
export function extensionAdminItems(extensions: readonly Extension[]): AdminItem[] {
  return extensions.flatMap((extension) =>
    extension.admin.map(
      (item): AdminItem => ({
        group: EXTENSION_GROUPS[item.group],
        label: item.label,
        path: extensionAdminPath(item),
        action: item.action,
        provided: true,
        extension: { id: extension.id, feature: extension.feature, item },
      }),
    ),
  );
}

/**
 * The Admin menu: the design doc's Navigation table, with addresses relative to `/{org}/admin`. Items whose screens a
 * later feature adds have `provided: false`, and are neither listed nor served until then (FR-020).
 */
export const ADMIN_MENU: readonly AdminItem[] = [
  { group: "General Settings", label: "General", path: "general", action: "platform:settings:manage", provided: true },
  {
    group: "General Settings",
    label: "License and modules",
    path: "general/license",
    action: "platform:license:manage",
    provided: true,
  },
  { group: "Organization", label: "Org tenant", path: "org/tenant", action: "platform:org:manage", provided: true },
  { group: "Organization", label: "Users", path: "org/users", action: "platform:user:manage", provided: true },
  { group: "Organization", label: "Teams", path: "org/teams", action: "platform:team:manage", provided: true },
  {
    group: "Organization",
    label: "Apps",
    path: "org/apps",
    action: "platform:app:manage",
    provided: true,
    alternative: "platform:app:create",
  },
  {
    group: "Organization",
    label: "Service accounts and API keys",
    path: "org/service-accounts",
    action: "platform:apikey:manage",
    provided: true,
  },
  { group: "Security", label: "Roles", path: "security/roles", action: "platform:role:read", provided: true },
  { group: "Security", label: "Policies", path: "security/policies", action: "platform:policy:manage", provided: true },
  {
    group: "Security",
    label: "Policy simulator",
    path: "security/simulator",
    action: "platform:policy:read",
    provided: true,
  },
  {
    group: "Security",
    label: "Authentication",
    path: "security/authentication",
    action: "platform:auth:manage",
    provided: false,
  },
  { group: "Security", label: "Audit log", path: "security/audit", action: "platform:audit:read", provided: true },
  {
    group: "Cloud Settings",
    label: "Cloud accounts",
    path: "cloud/accounts",
    action: "platform:cloudaccount:read",
    provided: true,
    requires: "cloud",
  },
  {
    group: "Cloud Settings",
    label: "Connection setup",
    path: "cloud/setup",
    action: "platform:cloudaccount:manage",
    provided: true,
    requires: "cloud",
  },
];

export const ADMIN_GROUPS: readonly AdminGroup[] = ["General Settings", "Organization", "Security", "Cloud Settings"];

/** Every platform Admin path, served or not, which extension Admin items can't reuse (feature 012). */
export function platformAdminPaths(): string[] {
  return ADMIN_MENU.map((item) => item.path);
}

export type IdentityScreen =
  | "sign-in"
  | "sign-up"
  | "verify-email"
  | "forgot-password"
  | "reset-password"
  | "no-org"
  | "invite"
  | "create-org";

/** Identity paths: no shell, and establishing identity isn't authorized with Cedar (constitution Principle II). */
const IDENTITY: { segments: string[]; screen: IdentityScreen; param?: string }[] = [
  { segments: ["sign-in"], screen: "sign-in" },
  { segments: ["sign-up"], screen: "sign-up" },
  { segments: ["verify-email"], screen: "verify-email" },
  { segments: ["forgot-password"], screen: "forgot-password" },
  { segments: ["reset-password"], screen: "reset-password" },
  { segments: ["no-org"], screen: "no-org" },
  { segments: ["invite"], screen: "invite", param: "token" },
  { segments: ["orgs", "new"], screen: "create-org" },
];

/** App slugs that would shadow the shell's org-level segments. */
export const RESERVED_APP_SLUGS = ["settings", "admin", "deletion"] as const;

/** The console's identity pages that need no session, for the proxy (feature 013 shares the list). */
export function identityPagePattern(): RegExp {
  const single = IDENTITY.filter((entry) => entry.segments.length === 1 && !entry.param).map(
    (entry) => entry.segments[0],
  );
  return new RegExp(`^/(?:${single.join("|")})/?$`);
}

/** Org slugs that would shadow identity paths or Next.js, plus a product's own top-level folders. */
export function reservedOrgSlugs(extra: readonly string[] = []): string[] {
  const first = IDENTITY.map((entry) => entry.segments[0] as string);
  return [...new Set([...first, "api", "_next", ...extra])];
}

export type AppSettingsTab = "general" | "members" | "modules" | `module:${string}`;

export type RouteMatch =
  | { kind: "not-found" }
  | { kind: "root" }
  | { kind: "identity"; screen: IdentityScreen; params: Record<string, string> }
  | { kind: "org-home"; org: string }
  | { kind: "org-deletion"; org: string }
  | { kind: "settings"; org: string; item: SettingsItem }
  | { kind: "admin"; org: string; item: AdminItem }
  | { kind: "module-admin"; org: string; module: Module; item: CompiledAdminItem; params: PathParams }
  | { kind: "app-root"; org: string; app: string }
  | { kind: "app-home"; org: string; app: string }
  | { kind: "dashboard"; org: string; app: string; module: Module }
  | { kind: "app-settings"; org: string; app: string; tab: AppSettingsTab }
  | { kind: "module-root"; org: string; app: string; module: Module }
  | { kind: "module-page"; org: string; app: string; module: Module; page: CompiledModulePage; params: PathParams };

export type RouteKind = Exclude<RouteMatch["kind"], "not-found">;

/** One entry of `cp.routes()`: everything the console can serve, with the action its page checks. */
export type ConsoleRoute = {
  kind: RouteKind;
  /** "/{org}/{app}/notes/items/[id]" */
  address: string;
  module: string | null;
  /** The action the page checks. Null for identity paths, the person's own Settings and App home. */
  action: string | null;
  /** Where the action is checked. */
  at: "org" | "app" | null;
};

export type RouteTable = {
  modules: readonly Module[];
  byId: ReadonlyMap<string, Module>;
  /** The Admin items this console serves: those provided, and whose feature it was given. */
  admin: readonly AdminItem[];
  routes: readonly ConsoleRoute[];
};

export function buildRouteTable(modules: readonly Module[], features: ConsoleFeatures = {}): RouteTable {
  const byId = new Map<string, Module>();
  for (const module of modules) {
    if (byId.has(module.id)) throw new ConsoleDeclarationError(module.id, "the console has two modules with this id.");
    byId.set(module.id, module);
  }
  const admin = [
    ...ADMIN_MENU.filter((item) => item.provided && (item.requires !== "cloud" || features.cloud === true)),
    ...extensionAdminItems(features.extensions ?? []),
  ];
  const routes: ConsoleRoute[] = [
    ...IDENTITY.map(
      (entry): ConsoleRoute => ({
        kind: "identity",
        address: `/${[...entry.segments, ...(entry.param ? [`[${entry.param}]`] : [])].join("/")}`,
        module: null,
        action: null,
        at: null,
      }),
    ),
    ...SETTINGS_MENU.map(
      (item): ConsoleRoute => ({
        kind: "settings",
        address: `/{org}/settings/${item.path}`,
        module: null,
        action: null,
        at: null,
      }),
    ),
    ...admin.map(
      (item): ConsoleRoute => ({
        kind: "admin",
        address: `/{org}/admin/${item.path}`,
        module: null,
        action: item.action,
        at: "org",
      }),
    ),
    { kind: "app-home", address: "/{org}/{app}/home", module: null, action: null, at: null },
    ...(["general", "members", "modules"] as const).map(
      (tab): ConsoleRoute => ({
        kind: "app-settings",
        address: `/{org}/{app}/settings/${tab}`,
        module: null,
        action: "platform:app:read",
        at: "app",
      }),
    ),
  ];
  for (const module of modules) {
    for (const page of module.pages) {
      routes.push({
        kind: "module-page",
        address: `/{org}/{app}/${module.id}/${page.source}`,
        module: module.id,
        action: page.action,
        at: "app",
      });
    }
    if (module.dashboard) {
      routes.push({
        kind: "dashboard",
        address: `/{org}/{app}/home/${module.id}`,
        module: module.id,
        action: module.dashboard.action,
        at: "app",
      });
    }
    if (module.app?.settings) {
      routes.push({
        kind: "app-settings",
        address: `/{org}/{app}/settings/${module.id}`,
        module: module.id,
        action: "platform:app:read",
        at: "app",
      });
    }
    for (const item of module.admin) {
      routes.push({
        kind: "module-admin",
        address: `/{org}/admin/m/${module.id}/${item.source}`,
        module: module.id,
        action: item.action,
        at: "org",
      });
    }
  }
  if (features.orgMode !== "single") return { modules, byId, admin, routes };
  // Feature 013: a single-org installation's addresses leave out the org, and it has no org to create.
  const single = routes
    .filter((route) => !(route.kind === "identity" && MULTI_ORG_ONLY_ADDRESSES.has(route.address)))
    .map((route) =>
      route.address.startsWith("/{org}") ? { ...route, address: route.address.slice("/{org}".length) || "/" } : route,
    );
  return { modules, byId, admin, routes: single };
}

const NOT_FOUND: RouteMatch = { kind: "not-found" };

function matchIdentity(path: string[]): RouteMatch | null {
  for (const entry of IDENTITY) {
    const length = entry.segments.length + (entry.param ? 1 : 0);
    if (path.length !== length || entry.segments.some((segment, index) => path[index] !== segment)) continue;
    const params: Record<string, string> = {};
    if (entry.param) {
      try {
        params[entry.param] = decodeURIComponent(path[length - 1] as string);
      } catch {
        return NOT_FOUND;
      }
    }
    return { kind: "identity", screen: entry.screen, params };
  }
  return null;
}

/**
 * Feature 013: in a single-org installation, routes carry this in place of the org's slug, which addresses leave out;
 * resolveFor fills in the one org.
 */
export const SINGLE_ORG = "";

/** Identity screens a single-org installation doesn't serve: there's no org to create. */
const MULTI_ORG_ONLY: ReadonlySet<IdentityScreen> = new Set(["create-org"]);
const MULTI_ORG_ONLY_ADDRESSES: ReadonlySet<string> = new Set(["/orgs/new"]);

/**
 * App slugs a single-org installation refuses, besides RESERVED_APP_SLUGS: its Apps sit at the top level, beside the
 * identity pages and Next.js (feature 013, research R3).
 */
export function singleOrgReservedAppSlugs(extra: readonly string[] = []): string[] {
  return [...new Set([...reservedOrgSlugs(extra), "orgs"])];
}

/** Which route an address is, by its path segments. It doesn't check access: resolveRequest does. */
export function matchRoute(table: RouteTable, path: string[], mode: OrgMode = "multi"): RouteMatch {
  if (mode === "single") {
    const identity = matchIdentity(path);
    if (identity) return identity.kind === "identity" && MULTI_ORG_ONLY.has(identity.screen) ? NOT_FOUND : identity;
    if (path[0] === "orgs") return NOT_FOUND;
    const match = matchOrgPath(table, [SINGLE_ORG, ...path]);
    // A single-org installation's one org is never scheduled for deletion from the console.
    return match.kind === "org-deletion" ? NOT_FOUND : match;
  }
  if (path.length === 0) return { kind: "root" };
  // Feature 005's screens and emails link a scheduled deletion as /orgs/{id}/deletion.
  if (path.length === 3 && path[0] === "orgs" && path[2] === "deletion") {
    return { kind: "org-deletion", org: path[1] as string };
  }
  const identity = matchIdentity(path);
  if (identity) return identity;
  return matchOrgPath(table, path);
}

/** An address under an org: `[org, …]`. */
function matchOrgPath(table: RouteTable, path: string[]): RouteMatch {
  const [org, second, ...rest] = path as [string, string | undefined, ...string[]];
  if (second === undefined) return { kind: "org-home", org };

  if (second === "settings") {
    const item = rest.length === 1 ? SETTINGS_MENU.find((entry) => entry.path === rest[0]) : undefined;
    return item ? { kind: "settings", org, item } : NOT_FOUND;
  }
  if (second === "deletion") return rest.length === 0 ? { kind: "org-deletion", org } : NOT_FOUND;
  if (second === "admin") {
    if (rest[0] === "m") {
      const module = rest[1] ? table.byId.get(rest[1]) : undefined;
      const found = module ? pickMatch(module.admin, rest.slice(2)) : null;
      return module && found
        ? { kind: "module-admin", org, module, item: found.pattern, params: found.params }
        : NOT_FOUND;
    }
    const item = table.admin.find((entry) => entry.path === rest.join("/"));
    return item ? { kind: "admin", org, item } : NOT_FOUND;
  }

  const app = second;
  const [third, ...tail] = rest;
  if (third === undefined) return { kind: "app-root", org, app };
  if (third === "home") {
    if (tail.length === 0) return { kind: "app-home", org, app };
    const module = tail.length === 1 ? table.byId.get(tail[0] as string) : undefined;
    return module?.dashboard ? { kind: "dashboard", org, app, module } : NOT_FOUND;
  }
  if (third === "settings") {
    if (tail.length === 0) return { kind: "app-settings", org, app, tab: "general" };
    if (tail.length !== 1) return NOT_FOUND;
    const tab = tail[0] as string;
    if (tab === "general" || tab === "members" || tab === "modules") return { kind: "app-settings", org, app, tab };
    return table.byId.get(tab)?.app?.settings ? { kind: "app-settings", org, app, tab: `module:${tab}` } : NOT_FOUND;
  }
  const module = table.byId.get(third);
  if (!module) return NOT_FOUND;
  if (tail.length === 0) return { kind: "module-root", org, app, module };
  const found = pickMatch(module.pages, tail);
  return found ? { kind: "module-page", org, app, module, page: found.pattern, params: found.params } : NOT_FOUND;
}
