/**
 * One request resolution, shared by the shell layout, the page and the metadata (feature 007, research R7). It runs
 * the checks in order and stops at the first failure: the address, the session, the org, the App, the module's
 * entitlement, then enablement and permission through feature 004's check. The page acts on the outcome; the layout
 * only renders the shell data it holds (research R6).
 *
 * Nothing here changes the session or writes cookies (tasks.md, "No side effects in renders"). Decisions are audited
 * by feature 004: one record for the page's own check, and one batch record for the shell's menus.
 */
import "server-only";

import { cache } from "react";

import { and, eq } from "drizzle-orm";

import { apps as appTable } from "../../db/schema/apps";
import { orgMembers, orgs as orgTable } from "../../db/schema/identity";
import type { IconComponent, Module } from "../../platform/module/define-module";
import type { RequestIdentity } from "../auth/identity";
import { resolveSessionIdentity, safeReturnPath } from "../auth/identity";
import { internalsOf } from "../auth/internals";
import { type Access, accessContext, createAccess, ensureReady, snapshotFor } from "../authz/access";
import type { ResourceRef } from "../authz/declarations";
import { authzInternalsOf } from "../authz/internals";
import type { OrgSnapshot } from "../authz/snapshot";
import { homeFor, myApps, myOrgs } from "../directory/home";
import { directoryInternalsOf } from "../directory/internals";
import { type LicenseNotice, type LicenseTermsView, licenseNoticesFor, licenseTerms } from "../license/shell";
import { appliesToOrgAndApps, probeFor } from "./gates";
import type { ConsoleInternals } from "./internals";
import { ADMIN_GROUPS, type AdminItem, matchRoute, type RouteMatch, SETTINGS_MENU } from "./routes";

export type NavLink = { label: string; href: string; current: boolean; icon?: IconComponent | undefined };
export type Crumb = { label: string; href?: string };
/**
 * A module's state for the person, in the App (feature 009, data-model.md, "Module state"). Expiring and grace are
 * "on". `not-licensed`, `locked`, `no-seat` and `over-limit` show a `ModuleUnavailableScreen` variant instead of the
 * module's content, and `read-only` shows its pages with a notice.
 */
export type ModuleState = "on" | "off" | "not-licensed" | "locked" | "read-only" | "no-seat" | "over-limit";

/** States in which the module's pages show an unavailable screen, and its variant. */
export const UNAVAILABLE: Partial<Record<ModuleState, UnavailableVariant>> = {
  "not-licensed": "upgrade",
  locked: "renew",
  "no-seat": "no-seat",
  "over-limit": "over-limit",
};
export type UnavailableVariant = "upgrade" | "renew" | "no-seat" | "over-limit";
/** States whose menu items stay visible, leading to the screen (FR-017a). */
const GATED: ReadonlySet<ModuleState> = new Set(["locked", "no-seat", "over-limit"]);

/**
 * A module's state from the authorization snapshot (feature 009, research R13), so the shell and the gate can't
 * disagree. Times are compared with the clock, like the gate.
 */
export function moduleStateFor(
  snapshot: OrgSnapshot | null,
  moduleId: string,
  userId: string | null,
  appId: string | null,
  now: number = Date.now(),
): ModuleState {
  const enabled = appId !== null && (snapshot?.appModules.get(appId)?.has(moduleId) ?? false);
  if (snapshot?.paidModules?.has(moduleId)) {
    if (!snapshot.entitlements.has(moduleId)) return "not-licensed";
    const terms = snapshot.licensing.get(moduleId);
    const expires = snapshot.entitlements.get(moduleId);
    if (terms ? terms.lockedAt !== null && now >= terms.lockedAt : expires != null && !(expires > now)) return "locked";
    if (appId !== null && !enabled) return "off";
    if (terms) {
      if (appId !== null && terms.overLimitApps.has(appId)) return "over-limit";
      if (terms.seats && userId !== null && !terms.seats.has(userId)) return "no-seat";
      if (terms.readOnlyAt !== null && now >= terms.readOnlyAt) return "read-only";
    }
  }
  return enabled ? "on" : "off";
}

export type ShellData = {
  /** `accent`: the org's accent color when the console's brand allows org customization (FR-031). */
  org: { id: string; slug: string; name: string; logo: string | null; accent: string | null };
  /** The App the page is in, or for org-level pages the App the person last used, for the module nav. */
  app: { id: string; slug: string; name: string } | null;
  /** Whether `app` is the page's own App (false on org-level pages). */
  inApp: boolean;
  lastAppId: string | null;
  user: { name: string; email: string };
  modules: { id: string; label: string; icon: IconComponent; accent?: string | undefined; items: NavLink[] }[];
  admin: { group: string; items: NavLink[] }[];
  settings: NavLink[];
  /** The App home's tabs: the landing page, then each allowed dashboard. Null outside the App home. */
  homeTabs: { label: string; href: string; current: boolean; module: string | null }[] | null;
  moduleStates: Record<string, ModuleState>;
  /** Feature 009: each module's state at the org, ignoring the App, for its Admin pages. */
  orgModuleStates: Record<string, ModuleState>;
  /** Feature 009: whether the person holds `platform:license:manage`, for the License and modules links (FR-022). */
  canManageLicense: boolean;
  /** Feature 009: each paid module's terms, for the renewal screen and notices. */
  licenseTerms: Record<string, LicenseTermsView>;
  /** Feature 009 (FR-024): the shell's license notices, only for people with `platform:license:manage`. */
  licenseNotices: LicenseNotice[];
  crumbs: Crumb[];
  /** The page title, for metadata and the last crumb. */
  title: string;
};

type OrgRef = { id: string; slug: string; name: string };

export type Resolution =
  | { outcome: "redirect"; to: string }
  | { outcome: "not-found"; shell: ShellData | null }
  | { outcome: "identity"; screen: Extract<RouteMatch, { kind: "identity" }>["screen"]; params: Record<string, string> }
  | { outcome: "org-deletion"; org: OrgRef }
  | { outcome: "switch-org"; org: OrgRef; returnTo: string }
  | { outcome: "unavailable"; variant: UnavailableVariant; shell: ShellData; module: Module; access: Access }
  | { outcome: "no-access"; shell: ShellData; admins: { name: string; image: string | null }[] }
  | { outcome: "org-home"; shell: ShellData }
  | {
      outcome: "allowed";
      shell: ShellData;
      route: Exclude<RouteMatch, { kind: "not-found" | "identity" | "root" }>;
      access: Access;
    };

export type ResolveInput = {
  /** The address's path segments, percent-encoded as in the URL. */
  path: string[];
  search: string;
  headers: Headers;
  /** The `cp_home` cookie: the home tab each App opens to (data-model.md, "Cookies"). */
  homeCookie?: string | undefined;
};

const NOT_FOUND = (shell: ShellData | null = null): Resolution => ({
  outcome: "not-found",
  shell: shell
    ? {
        ...shell,
        title: "Not found",
        crumbs: [{ label: shell.org.name, href: `/${shell.org.slug}` }, { label: "Not found" }],
      }
    : null,
});

function parseHomeCookie(value: string | undefined): Record<string, string> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(decodeURIComponent(value)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

async function lastAppOf(internals: ConsoleInternals, identity: RequestIdentity, orgId: string) {
  if (identity.principal.type !== "user") return null;
  const db = directoryInternalsOf(internals.directory).db;
  const [row] = await db
    .select({ lastAppId: orgMembers.lastAppId })
    .from(orgMembers)
    .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, identity.principal.userId)))
    .limit(1);
  return row?.lastAppId ?? null;
}

type Checks = {
  /** Keyed "<action>@app" or "<action>@org", with "#license" when decided without the license gate. */
  allowed: Map<string, boolean>;
  states: Record<string, ModuleState>;
  /** Each module's state at the org, ignoring the App. */
  orgStates: Record<string, ModuleState>;
  snapshot: OrgSnapshot | null;
};

/**
 * The resource an org-level page checks its action against: the org, or for a platform action that applies only to
 * Apps (such as `platform:app:manage`), the App the person is in or last used. Cedar decides either way.
 */
function orgProbe(definition: ConsoleInternals["authz"]["definition"], action: string, app: { id: string } | null) {
  return probeFor(definition, action, null) ?? (app ? probeFor(definition, action, app.id) : null);
}

/** At most this many Apps are probed for an Admin item allowed only per App. */
const APP_PROBE_LIMIT = 200;

/**
 * One batch decision for every menu item, and the module states, for the shell (research R7). For a paid module
 * that's locked, out of seats or over its App limit, the items are decided without the license gate as well, so they
 * stay visible and lead to its screen (feature 009, FR-017a); that's recorded in the same batch.
 */
async function shellChecks(
  internals: ConsoleInternals,
  access: Access,
  orgId: string,
  app: { id: string } | null,
  /** For Admin items allowed only per App: the Apps the person can reach. */
  appIds: string[],
): Promise<Checks> {
  const { definition } = internals.authz;
  const authz = authzInternalsOf(internals.authz);
  let snapshot: OrgSnapshot | null = null;
  try {
    await ensureReady(authz);
    snapshot = await snapshotFor(authz, orgId);
  } catch {
    snapshot = null;
  }
  const person = access.identity.principal;
  const userId = person.type === "user" ? person.userId : null;
  const states: Record<string, ModuleState> = {};
  for (const module of internals.modules)
    states[module.id] = moduleStateFor(snapshot, module.id, userId, app?.id ?? null);
  // An org-level state ignores the App: for the module's Admin items.
  const orgStates: Record<string, ModuleState> = {};
  for (const module of internals.modules) orgStates[module.id] = moduleStateFor(snapshot, module.id, userId, null);

  const pairs = new Map<string, { action: string; resource: ResourceRef; ignoreLicense?: boolean }>();
  const add = (action: string, at: "app" | "org", ignoreLicense = false) => {
    const key = `${action}@${at}${ignoreLicense ? "#license" : ""}`;
    if (pairs.has(key)) return;
    const resource = at === "app" ? probeFor(definition, action, app?.id ?? null) : orgProbe(definition, action, app);
    if (resource) pairs.set(key, { action, resource, ...(ignoreLicense ? { ignoreLicense } : {}) });
  };
  if (app) {
    for (const module of internals.modules) {
      const gated = GATED.has(states[module.id] as ModuleState);
      for (const item of module.nav) add(item.action, "app", gated);
      if (module.dashboard) add(module.dashboard.action, "app", gated);
    }
  }
  for (const item of internals.table.admin) {
    add(item.action, "org");
    if (item.alternative) add(item.alternative, "org");
  }
  add("platform:license:manage", "org");
  for (const module of internals.modules) {
    const gated = GATED.has(orgStates[module.id] as ModuleState);
    for (const item of module.admin) add(item.action, "org", gated);
  }
  // Admin items whose action can be granted per App are also checked on each App the person can reach, in the same
  // batch, so the shell stays one audit record (feature 008, research R2). Inside an App, the page's access limits
  // these probes to that App.
  const perAppActions = [
    ...new Set(internals.table.admin.flatMap((item) => [item.action, ...(item.alternative ? [item.alternative] : [])])),
  ].filter((action) => appliesToOrgAndApps(definition, action));
  for (const action of perAppActions) {
    for (const id of appIds.slice(0, APP_PROBE_LIMIT)) {
      pairs.set(`${action}@app:${id}`, { action, resource: { type: "platform::App", id } });
    }
  }

  const entries = [...pairs.entries()];
  const results = entries.length
    ? await accessContext(access).batch(
        entries.map(([, pair]) => pair),
        "batch",
      )
    : [];
  const allowed = new Map(entries.map(([key], index) => [key, results[index] === true]));
  for (const action of perAppActions) {
    if (appIds.some((id) => allowed.get(`${action}@app:${id}`) === true)) allowed.set(`${action}@org`, true);
  }

  return { allowed, states, orgStates, snapshot };
}

function buildShell(
  internals: ConsoleInternals,
  input: {
    identity: RequestIdentity;
    org: ShellData["org"];
    app: ShellData["app"];
    inApp: boolean;
    lastAppId: string | null;
    checks: Checks;
    current: string;
    homeTab: string | null;
  },
): ShellData {
  const { org, app, checks } = input;
  const can = (action: string, at: "app" | "org") => checks.allowed.get(`${action}@${at}`) === true;
  // A gated paid module's items are shown when the person would be allowed but for the license (FR-017a).
  const canIn = (module: string, action: string, at: "app" | "org") => {
    const state = at === "app" ? checks.states[module] : checks.orgStates[module];
    return GATED.has(state as ModuleState) ? checks.allowed.get(`${action}@${at}#license`) === true : can(action, at);
  };
  // Menus show a module unless it's off here or not licensed at all (FR-017a).
  const listed = (state: ModuleState | undefined) => state !== undefined && state !== "off" && state !== "not-licensed";
  const orgBase = `/${org.slug}`;
  const appBase = app ? `${orgBase}/${app.slug}` : null;
  const link = (label: string, href: string, icon?: IconComponent): NavLink => ({
    label,
    href,
    current: input.current === href || input.current.startsWith(`${href}/`),
    ...(icon ? { icon } : {}),
  });

  const modules: ShellData["modules"] = [];
  if (appBase) {
    for (const module of internals.modules) {
      if (!listed(checks.states[module.id])) continue;
      const items = module.nav
        .filter((item) => canIn(module.id, item.action, "app"))
        .map((item) => link(item.label, `${appBase}/${module.id}/${item.page}`, item.icon));
      if (items.length)
        modules.push({
          id: module.id,
          label: module.label,
          icon: module.icon,
          accent: internals.accents[module.id],
          items,
        });
    }
  }

  const admin: ShellData["admin"] = [];
  for (const group of ADMIN_GROUPS) {
    const allowedItem = (item: AdminItem) =>
      can(item.action, "org") || (item.alternative !== undefined && can(item.alternative, "org"));
    const items = internals.table.admin
      .filter((item) => item.group === group && allowedItem(item))
      .map((item) => link(item.label, `${orgBase}/admin/${item.path}`));
    if (items.length) admin.push({ group, items });
  }
  for (const module of internals.modules) {
    if (checks.orgStates[module.id] === "not-licensed") continue;
    const items = module.admin
      .filter((item) => canIn(module.id, item.action, "org"))
      .map((item) => link(item.label, `${orgBase}/admin/m/${module.id}/${item.source}`));
    if (items.length) admin.push({ group: module.label, items });
  }

  let homeTabs: ShellData["homeTabs"] = null;
  if (appBase && input.inApp && input.homeTab !== null) {
    const dashboards = internals.modules.filter(
      (module) =>
        module.dashboard && listed(checks.states[module.id]) && canIn(module.id, module.dashboard.action, "app"),
    );
    homeTabs = [
      { label: "Overview", href: `${appBase}/home`, current: input.homeTab === "home", module: null },
      ...dashboards.map((module) => ({
        label: module.dashboard?.label ?? module.label,
        href: `${appBase}/home/${module.id}`,
        current: input.homeTab === module.id,
        module: module.id,
      })),
    ];
  }

  const person = input.identity.principal;
  return {
    org,
    app,
    inApp: input.inApp,
    lastAppId: input.lastAppId,
    user: person.type === "user" ? { name: person.name, email: person.email } : { name: person.name, email: "" },
    modules,
    admin,
    settings: SETTINGS_MENU.map((item) => link(item.label, `${orgBase}/settings/${item.path}`)),
    homeTabs,
    moduleStates: checks.states,
    orgModuleStates: checks.orgStates,
    canManageLicense: can("platform:license:manage", "org"),
    licenseTerms: licenseTerms(
      checks.snapshot,
      internals.modules.filter((module) => module.license?.required).map((module) => module.id),
    ),
    licenseNotices: can("platform:license:manage", "org")
      ? licenseNoticesFor(
          checks.snapshot,
          internals.modules.map((module) => ({ id: module.id, label: module.label })),
        )
      : [],
    crumbs: [],
    title: "",
  };
}

/**
 * The breadcrumbs (FR-014): org › App › module or menu › page. Levels that aren't pages of their own, such as "Admin"
 * and its groups, are plain text, and so is any level the menus didn't offer the person.
 */
export function crumbsFor(route: RouteMatch, shell: ShellData, title: string): Crumb[] {
  const org = `/${shell.org.slug}`;
  const crumbs: Crumb[] = [{ label: shell.org.name, href: org }];
  const app = shell.inApp && shell.app ? shell.app : null;
  const appBase = app ? `${org}/${app.slug}` : null;
  if (app && appBase) crumbs.push({ label: app.name, href: `${appBase}/home` });
  switch (route.kind) {
    case "settings":
      crumbs.push({ label: "Settings" });
      break;
    case "admin":
      crumbs.push({ label: "Admin" }, { label: route.item.group });
      break;
    case "module-admin":
      crumbs.push({ label: "Admin" }, { label: route.module.label });
      break;
    case "dashboard":
    case "app-home":
      crumbs.push({ label: "Home" });
      break;
    case "app-settings":
      crumbs.push({ label: "Settings", href: `${appBase}/settings` });
      break;
    case "module-page": {
      const first = shell.modules.find((module) => module.id === route.module.id)?.items[0];
      crumbs.push(first ? { label: route.module.label, href: first.href } : { label: route.module.label });
      break;
    }
    default:
      break;
  }
  crumbs.push({ label: title });
  return crumbs;
}

/** The current tab of an App home address, or null for any other address. */
function homeTabOf(route: RouteMatch): string | null {
  if (route.kind === "app-home") return "home";
  if (route.kind === "dashboard") return route.module.id;
  return null;
}

/** The checks for one request. Separate from Next.js, so integration tests call it with plain headers. */
export async function resolveFor(internals: ConsoleInternals, input: ResolveInput): Promise<Resolution> {
  const route = matchRoute(internals.table, input.path);
  if (route.kind === "not-found") return NOT_FOUND();
  if (route.kind === "identity") return { outcome: "identity", screen: route.screen, params: route.params };

  // `path` holds the address's segments still percent-encoded; matchRoute decodes params itself.
  const here = `/${input.path.join("/")}`;
  const returnTo = safeReturnPath(`${here}${input.search}`) ?? "/";
  const identity = await resolveSessionIdentity(internals.auth, input.headers);
  const pages = internalsOf(internals.auth).environment.pages;
  if (!identity || identity.principal.type !== "user") {
    return {
      outcome: "redirect",
      to: here === "/" ? pages.signIn : `${pages.signIn}?callbackURL=${encodeURIComponent(returnTo)}`,
    };
  }

  const orgs = await myOrgs(identity, internals.directory);
  if (route.kind === "root") {
    const current = orgs.find((org) => org.current && !org.scheduledForDeletion);
    if (current) return { outcome: "redirect", to: `/${current.slug}` };
    return { outcome: "redirect", to: orgs.some((org) => !org.scheduledForDeletion) ? pages.chooseOrg : pages.noOrg };
  }

  const found = orgs.find((org) => org.slug === route.org || (route.kind === "org-deletion" && org.id === route.org));
  if (!found) return NOT_FOUND();
  const org = { id: found.id, slug: found.slug, name: found.name, logo: found.logo, accent: null as string | null };
  if (found.scheduledForDeletion) {
    return route.kind === "org-deletion" ? { outcome: "org-deletion", org } : NOT_FOUND();
  }
  if (route.kind === "org-deletion") return NOT_FOUND();
  if (identity.orgId !== found.id) return { outcome: "switch-org", org, returnTo };

  if (internals.brand.orgCustomization) {
    const db = directoryInternalsOf(internals.directory).db;
    const [row] = await db
      .select({ accent: orgTable.accentColor })
      .from(orgTable)
      .where(eq(orgTable.id, found.id))
      .limit(1);
    org.accent = row?.accent ?? null;
  }
  const authz = authzInternalsOf(internals.authz);
  const orgAccess = createAccess(authz, identity, {});
  const reachable = await myApps(orgAccess);
  const lastAppId = await lastAppOf(internals, identity, found.id);
  const routeApp = "app" in route ? route.app : null;
  const app = routeApp ? reachable.find((candidate) => candidate.slug === routeApp || candidate.id === routeApp) : null;
  if (routeApp && !app) {
    // Someone whose current App became unreachable goes somewhere they can still reach (feature 005, FR-025). A shared
    // link to an App they can't reach is not found, so it reveals nothing (FR-010).
    // Only the App they were last in counts, and only once they can't reach it.
    let wasCurrent = false;
    if (lastAppId !== null && !reachable.some((candidate) => candidate.id === lastAppId)) {
      const [last] = await directoryInternalsOf(internals.directory)
        .db.select({ id: appTable.id, slug: appTable.slug })
        .from(appTable)
        .where(and(eq(appTable.id, lastAppId), eq(appTable.orgId, found.id)))
        .limit(1);
      wasCurrent = last !== undefined && (last.slug === routeApp || last.id === routeApp);
    }
    return wasCurrent ? { outcome: "redirect", to: `/${found.slug}?notice=app-unavailable` } : NOT_FOUND();
  }
  // The org home usually just redirects into an App, so that's decided before the shell's checks.
  const orgHome = route.kind === "org-home" ? await homeFor(orgAccess) : null;
  if (orgHome?.kind === "app") return { outcome: "redirect", to: `/${found.slug}/${orgHome.slug}` };
  const navApp = app ?? reachable.find((candidate) => candidate.id === lastAppId) ?? null;
  const access = app ? createAccess(authz, identity, { appId: app.id }) : orgAccess;
  const reachableAppIds = reachable.map((candidate) => candidate.id);
  const checks = await shellChecks(internals, access, found.id, navApp, reachableAppIds);
  const homeTab = homeTabOf(route);
  const shell = buildShell(internals, {
    identity,
    org,
    app: navApp ? { id: navApp.id, slug: navApp.slug, name: navApp.name } : null,
    inApp: Boolean(app),
    lastAppId,
    checks,
    current: here,
    homeTab,
  });
  const allowed = (title: string): Resolution => ({
    outcome: "allowed",
    shell: { ...shell, title, crumbs: crumbsFor(route, shell, title) },
    route: route as Extract<Resolution, { outcome: "allowed" }>["route"],
    access,
  });
  const check = async (action: string, appId: string | null) => {
    const probe =
      appId === null
        ? orgProbe(internals.authz.definition, action, navApp)
        : probeFor(internals.authz.definition, action, appId);
    return probe ? access.check(action, probe) : false;
  };
  const unavailable = (module: Module, state: ModuleState | undefined): Resolution | null => {
    const variant = state ? UNAVAILABLE[state] : undefined;
    if (!variant) return null;
    return {
      outcome: "unavailable",
      variant,
      shell: { ...shell, title: module.label, crumbs: crumbsFor(route, shell, module.label) },
      module,
      access,
    };
  };
  const appBase = app ? `/${found.slug}/${app.slug}` : "";

  switch (route.kind) {
    case "org-home": {
      const home = orgHome ?? (await homeFor(orgAccess));
      if (home.kind === "app") return { outcome: "redirect", to: `/${found.slug}/${home.slug}` };
      const crumbs = [{ label: org.name }];
      if (home.kind === "no-access") {
        return { outcome: "no-access", shell: { ...shell, title: org.name, crumbs }, admins: home.admins };
      }
      return { outcome: "org-home", shell: { ...shell, title: org.name, crumbs } };
    }
    case "settings":
      return allowed(route.item.label);
    case "admin": {
      const { item } = route;
      // An action granted only per App counts when the shell's batch allowed it on one of the person's Apps (feature
      // 008, research R2).
      const allowedHere = async (action: string) =>
        (await check(action, null)) ||
        (appliesToOrgAndApps(internals.authz.definition, action) && checks.allowed.get(`${action}@org`) === true);
      const ok = (await allowedHere(item.action)) || (item.alternative ? await allowedHere(item.alternative) : false);
      return ok ? allowed(item.label) : NOT_FOUND(shell);
    }
    case "module-admin": {
      const screen = unavailable(route.module, checks.orgStates[route.module.id]);
      if (screen) return screen;
      return (await check(route.item.action, null)) ? allowed(route.item.label) : NOT_FOUND(shell);
    }
    case "app-root": {
      const remembered = parseHomeCookie(input.homeCookie)[app?.id ?? ""];
      const dashboard = remembered ? internals.table.byId.get(remembered) : undefined;
      const open =
        dashboard?.dashboard &&
        (checks.states[dashboard.id] === "on" || checks.states[dashboard.id] === "read-only") &&
        checks.allowed.get(`${dashboard.dashboard.action}@app`) === true;
      return { outcome: "redirect", to: open ? `${appBase}/home/${dashboard.id}` : `${appBase}/home` };
    }
    case "app-home":
      return allowed("Overview");
    case "dashboard": {
      const { module } = route;
      const screen = unavailable(module, checks.states[module.id]);
      if (screen) return screen;
      const action = module.dashboard?.action ?? "";
      return (await check(action, app?.id ?? null))
        ? allowed(module.dashboard?.label ?? module.label)
        : NOT_FOUND(shell);
    }
    case "app-settings": {
      if (route.tab.startsWith("module:")) {
        const moduleId = route.tab.slice("module:".length);
        const module = internals.table.byId.get(moduleId);
        // The settings tab shows the unavailable screen too (FR-017), and opens read-only with saving off.
        const screen = module ? unavailable(module, checks.states[moduleId]) : null;
        if (screen) return screen;
        if (checks.states[moduleId] !== "on" && checks.states[moduleId] !== "read-only") return NOT_FOUND(shell);
      }
      const tab = route.tab.startsWith("module:")
        ? (internals.table.byId.get(route.tab.slice("module:".length))?.app?.settings?.label ?? "Module")
        : { general: "General", members: "Members", modules: "Modules" }[route.tab as "general"];
      return (await check("platform:app:read", app?.id ?? null)) ? allowed(tab) : NOT_FOUND(shell);
    }
    case "module-root":
    case "module-page": {
      const { module } = route;
      const screen = unavailable(module, checks.states[module.id]);
      if (screen) return screen;
      if (route.kind === "module-root") {
        const first = module.nav.find((item) => checks.allowed.get(`${item.action}@app`) === true);
        return first && (checks.states[module.id] === "on" || checks.states[module.id] === "read-only")
          ? { outcome: "redirect", to: `${appBase}/${module.id}/${first.page}` }
          : NOT_FOUND(shell);
      }
      const nav = module.nav.find((item) => item.page === route.page.source);
      const title = typeof route.page.title === "string" ? route.page.title : (nav?.label ?? module.label);
      return (await check(route.page.action, app?.id ?? null)) ? allowed(title) : NOT_FOUND(shell);
    }
    default:
      return NOT_FOUND(shell);
  }
}

/** The request's resolution, once per request (React cache): the layout, page and metadata share it. */
export const resolveRequest = cache(async (internals: ConsoleInternals, path: string, search: string) => {
  const { headers, cookies } = await import("next/headers");
  return resolveFor(internals, {
    path: path ? path.split("/") : [],
    search,
    headers: await headers(),
    homeCookie: (await cookies()).get("cp_home")?.value,
  });
});
