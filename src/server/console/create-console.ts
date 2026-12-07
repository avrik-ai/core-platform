/**
 * createConsole (feature 007, contracts/console.md, research R1, R2 and R9): a product's brand, landing page and
 * modules become a console. It creates feature 003's auth, 004's authz and 005's directory from the console's options,
 * checks the composition, and returns what the product re-exports from about ten thin files around one optional
 * catch-all route.
 *
 * Every check runs when `console.ts` is first imported, which happens during `next build` and at server start, so a
 * conflicting declaration fails the build or the start (FR-003).
 */
import "server-only";

import type { ReactNode } from "react";

import type { NextRequest, NextResponse } from "next/server";

import { and, eq, isNull } from "drizzle-orm";
import type { Metadata, Viewport } from "next";
import { z } from "zod";

import type { CorePlatformDatabase } from "../../db/migrate";
import { apps as appTable } from "../../db/schema/apps";
import { ConsoleDeclarationError, type Loader, type Module } from "../../platform/module/define-module";
import type { Brand } from "../../ui/brand/define-brand";
import { describedRoutes } from "../api/describe";
import { errorResponse } from "../api/errors";
import { type CorePlatformAudit, createCorePlatformAudit } from "../audit/create-audit";
import { type CorePlatformAuth, type CorePlatformAuthOptions, createCorePlatformAuth } from "../auth/create-auth";
import { orgEntry, requireSession } from "../auth/identity";
import { internalsOf } from "../auth/internals";
import { type Access, bindAccess, createAccess, getAccess } from "../authz/access";
import { type CorePlatformAuthz, createCorePlatformAuthz } from "../authz/create-authz";
import type { ModuleAuthorization } from "../authz/declarations";
import { authzInternalsOf } from "../authz/internals";
import { originAllowed } from "../authz/routes";
import type { AuthzDefinition } from "../authz/schema";
import { type CorePlatformCloud, type CorePlatformCloudOptions, createCorePlatformCloud } from "../cloud/create-cloud";
import {
  type CorePlatformDirectory,
  type CorePlatformDirectoryOptions,
  createCorePlatformDirectory,
} from "../directory/create-directory";
import { directoryInternalsOf } from "../directory/internals";
import { type OrgMode, resolveOrgMode } from "../directory/org-mode";
import { createProvisioningApi } from "../directory/provisioning";
import { checkExtensionRoutes, checkExtensions } from "../extensions/compose";
import { ExtensionDeclarationError } from "../extensions/errors";
import { connectExtensions } from "../extensions/services";
import type { Extension } from "../extensions/types";
import { type CorePlatformKeys, createCorePlatformKeys } from "../keys/create-keys";
import {
  type CorePlatformLicensing,
  createCorePlatformLicensing,
  type LicensingOptions,
} from "../license/create-licensing";
import { trustedDatabase } from "../trust/database";
import { registerSealedTables } from "../trust/registry";
import { createTrustRuntime, type TrustOptions } from "../trust/runtime";
import { brandEmailOptions, moduleAccents } from "./brand";
import { probeFor } from "./gates";
import { type ConsoleInternals, registerConsole } from "./internals";
import { type ContentSecurityPolicySources, checkedSources, consoleProxy } from "./proxy";
import {
  buildRouteTable,
  type ConsoleRoute,
  platformAdminPaths,
  RESERVED_APP_SLUGS,
  reservedOrgSlugs,
  singleOrgReservedAppSlugs,
} from "./routes";
import { startConsole } from "./start";
import type { LandingPageProps, SearchParams } from "./types";

export type ConsoleOptions = {
  /** The console's brand: the product's, or the host's in a suite. */
  brand: Brand;
  /** The App home's landing page, at `/{org}/{app}/home`. */
  landing: Loader<LandingPageProps>;
  /** In the order the sidebar, palette and home tabs show them. */
  modules: Module[];
  /** A Drizzle node-postgres database, as features 003 to 005 take. */
  database: CorePlatformDatabase;
  /** Feature 003's options, minus what the console provides: the identity pages are the console's own addresses. */
  auth: Omit<CorePlatformAuthOptions, "db" | "brand" | "pages">;
  /** Feature 005's options, minus what the console provides. */
  directory?: Omit<CorePlatformDirectoryOptions, "modules" | "reservedSlugs">;
  /** Extra top-level segments org slugs can't use, such as a product's `public/` folders. */
  reservedPaths?: string[];
  /**
   * The pages' Content-Security-Policy. By default, pages run only the console's own scripts, load images, fonts and
   * styles from the console, and send requests only to it. Name what a product's pages need besides, such as an API
   * its module calls from the browser (`connectSrc`) or a script it loads (`scriptSrc`). `false` sends no policy, for
   * a product that sets its own.
   */
  contentSecurityPolicy?: ContentSecurityPolicySources | false;
  /**
   * Feature 006's cloud accounts, minus the paths the console provides. With them, Admin › Cloud Settings lists Cloud
   * accounts and Connection setup; without them, the group is hidden.
   */
  cloud?: Omit<CorePlatformCloudOptions, "paths">;
  /** Feature 009: license keys and paid modules (contracts/server.md). */
  licensing?: LicensingOptions;
  /** Feature 012: extensions from defineExtension, composed when the console is built. */
  extensions?: readonly Extension[];
  /**
   * Where the installation key comes from (docs/security.md). Defaults to `CORE_PLATFORM_MASTER_KEY` or
   * `CORE_PLATFORM_MASTER_KEY_FILE`.
   */
  trust?: TrustOptions;
};

type PathParams = Promise<{ path?: string[] }>;

export type Console = {
  /** For the product's own server code: the console's auth, authz and directory. */
  auth: CorePlatformAuth;
  authz: CorePlatformAuthz;
  directory: CorePlatformDirectory;
  /** Feature 006's cloud accounts, when the console was given `cloud`. */
  cloud: CorePlatformCloud | null;
  /** Feature 009: billing grants, notices and the installation id, for installation-level code. */
  licensing: CorePlatformLicensing;
  /** Feature 008's service accounts and keys; schedule `checkExpiringKeys(cp.keys)` daily. */
  keys: CorePlatformKeys;
  /** Feature 008's audit log; schedule `applyAuditRetention(cp.audit)` daily. */
  audit: CorePlatformAudit;
  /** `className` goes on <body>, such as the product's next/font variables. */
  RootLayout: (props: { children: ReactNode; className?: string }) => Promise<ReactNode>;
  ShellLayout: (props: { children: ReactNode; params: PathParams }) => Promise<ReactNode>;
  Page: (props: { params: PathParams; searchParams: Promise<SearchParams> }) => Promise<ReactNode>;
  Loading: () => Promise<ReactNode>;
  NotFound: () => Promise<ReactNode>;
  /** The root metadata: name, tagline and favicon. */
  metadata: () => Promise<Metadata>;
  /** Each page's title, "{page} · {App} · {brand}". */
  pageMetadata: (props: { params: PathParams }) => Promise<Metadata>;
  viewport: Viewport;
  api: Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", (request: Request) => Promise<Response>>;
  proxy: (request: NextRequest) => Promise<NextResponse>;
  /** Feature 013: whether this is a single-org or a multi-org installation. */
  orgMode: OrgMode;
  /** Call from instrumentation.ts's register(): records the modules and logs startup warnings (research R12). */
  start: () => Promise<void>;
  /** Everything the console can serve, with the action each page checks (the authorization matrix). */
  routes: () => ConsoleRoute[];
};

/** Every action a module names must be declared, and must apply where its item lives (research R7). */
function checkActions(module: Module, definition: AuthzDefinition) {
  const inApp = (where: string, action: string) => [where, action, "app"] as const;
  const uses = [
    ...module.nav.map((item) => inApp(`the nav item "${item.label}"`, item.action)),
    ...module.pages.map((page) => inApp(`the page ${page.source}`, page.action)),
    ...(module.dashboard ? [inApp("the dashboard", module.dashboard.action)] : []),
    ...module.admin.map((item) => [`the Admin item "${item.label}"`, item.action, "org"] as const),
  ];
  for (const [where, action, at] of uses) {
    if (!definition.actions.has(action)) {
      throw new ConsoleDeclarationError(
        module.id,
        `${where} requires ${action}, which no module or the platform declares.`,
      );
    }
    if (!probeFor(definition, action, at === "app" ? "app" : null)) {
      throw new ConsoleDeclarationError(
        module.id,
        at === "app"
          ? `${where} requires ${action}, which doesn't apply to anything in an App.`
          : `${where} is an org-level page, so its action ${action} must apply to an org-level resource type (scope "org-or-app") or the org.`,
      );
    }
  }
}

const render = () => import("./render");

export function createConsole(options: ConsoleOptions): Console {
  if (options.modules.length === 0) throw new ConsoleDeclarationError(null, "a console needs at least one module.");
  const orgMode = resolveOrgMode(options.directory?.orgs?.mode);
  const table = buildRouteTable(options.modules, {
    cloud: options.cloud !== undefined,
    extensions: options.extensions ?? [],
    orgMode,
  });
  const authorization: ModuleAuthorization[] = options.modules.map((module) =>
    module.license ? { ...module.authorization, license: module.license } : module.authorization,
  );

  const trust = createTrustRuntime(options.trust);
  const expiry = options.trust?.publishExpirySeconds;
  if (expiry !== undefined && !(Number.isInteger(expiry) && expiry >= 60 && expiry <= 3600)) {
    throw new Error("createConsole: trust.publishExpirySeconds must be a whole number from 60 to 3600.");
  }
  const database = trustedDatabase(options.database, trust);
  const extensions = options.extensions ?? [];
  // Extensions' own access records are sealed like the platform's (docs/security.md).
  registerSealedTables(extensions.flatMap((extension) => extension.sealedTables));
  checkExtensions(extensions, {
    moduleIds: options.modules.map((module) => module.id),
    platformAdminPaths: platformAdminPaths(),
  });
  const auth = createCorePlatformAuth({
    ...options.auth,
    // A console has no org chooser (feature 013): someone with no current org goes to `/`, which lands them in their
    // last-used org, or "no org yet".
    pages: { chooseOrg: "/" },
    db: database,
    brand: brandEmailOptions(options.brand, options.auth.baseURL),
    extensions,
  });
  // Feature 013: the sign-in hooks join a single-org installation's one org (research R8).
  internalsOf(auth).environment.orgMode = orgMode;
  const authz = createCorePlatformAuthz(auth, { modules: authorization });
  for (const module of options.modules) checkActions(module, authz.definition);

  // Feature 013: a single-org installation's Apps sit at the top level, so they also can't take its other addresses.
  const reservedSlugs = {
    org: reservedOrgSlugs(options.reservedPaths ?? []),
    app: [
      ...RESERVED_APP_SLUGS,
      ...(orgMode === "single" ? singleOrgReservedAppSlugs(options.reservedPaths ?? []) : []),
    ],
  };
  const directory = createCorePlatformDirectory(authz, {
    ...options.directory,
    ...(options.brand.orgCustomization
      ? {
          orgCustomization: {
            backgrounds: {
              ...(options.brand.backgrounds?.light ? { light: options.brand.backgrounds.light } : {}),
              ...(options.brand.backgrounds?.dark ? { dark: options.brand.backgrounds.dark } : {}),
            },
          },
        }
      : {}),
    modules: options.modules.flatMap((module) => (module.app ? [module.app] : [])),
    reservedSlugs,
  });
  // Its routes join feature 003's apiHandler, which the console's api serves.
  const cloud = options.cloud
    ? createCorePlatformCloud(directory, { ...options.cloud, paths: { accounts: "/{org}/admin/cloud/accounts" } })
    : null;
  // Feature 008: service accounts and keys, and the audit log, for the Admin items and their API routes.
  const keys = createCorePlatformKeys(directory, { paths: { serviceAccounts: "/{org}/admin/org/service-accounts" } });
  const audit = createCorePlatformAudit(directory);

  const licensing = createCorePlatformLicensing(directory, options.licensing);
  // Feature 012: extension routes, checked against every platform route, then served before the platform's route
  // groups, which would otherwise answer them (research R9). They stay out of core-platform's API document.
  checkExtensionRoutes(
    extensions,
    describedRoutes(auth).map((route) => `${route.method.toUpperCase()} ${route.path}`),
  );
  // A change made with a session cookie must come from the console's own site, as for platform routes, so an extension
  // route can't be driven from another site (cross-site request forgery).
  const authzInternals = authzInternalsOf(authz);
  internalsOf(auth).parts.apiRoutes.unshift(
    ...extensions.flatMap((extension) =>
      extension.routes.map((route) => ({
        ...route,
        handle: (request: Request) =>
          request.headers.has("cookie") && !originAllowed(authzInternals, request)
            ? Promise.resolve(errorResponse("forbidden_origin"))
            : route.handle(request),
      })),
    ),
  );
  // Every action an extension's Admin item names must be declared.
  for (const item of table.admin) {
    if (item.extension && !authz.definition.actions.has(item.action)) {
      throw new ExtensionDeclarationError(
        item.extension.id,
        `the Admin item "${item.label}" requires ${item.action}, which nothing declares`,
      );
    }
  }
  // Feature 012: each extension's directory provisioning gets its own provisioning API, and `connect` gets the same
  // API with the extension's other services, once, before any request.
  connectExtensions({
    db: database,
    authz,
    // Better Auth answers every method with the one handler.
    authHandler: (request) => auth.handler.GET(request),
    secret: options.auth.secret,
    extensions,
    provisioning: (extension) => {
      const api = createProvisioningApi(database, extension);
      extension.provisioning?.connect(api);
      return api;
    },
  });

  const internals: ConsoleInternals = {
    brand: options.brand,
    landing: options.landing,
    modules: options.modules,
    extensions,
    table,
    auth,
    authz,
    directory,
    authorization,
    reservedSlugs,
    orgMode: directoryInternalsOf(directory).orgMode,
    accents: moduleAccents(options.modules, options.brand),
    baseURL: options.auth.baseURL,
    contentSecurityPolicy:
      options.contentSecurityPolicy === false ? false : checkedSources(options.contentSecurityPolicy ?? {}),
    trust,
    trustOptions: options.trust ?? {},
  };
  const api = async (request: Request) => {
    const path = new URL(request.url).pathname;
    const handlers = path.startsWith("/api/core-platform/") ? auth.apiHandler : auth.handler;
    return handlers[request.method as keyof typeof handlers](request);
  };
  const cp: Console = {
    auth,
    authz,
    directory,
    cloud,
    licensing,
    keys,
    audit,
    orgMode: directoryInternalsOf(directory).orgMode,
    // The render layer loads on first use, so seeds, CLIs and tests that only need auth, authz and the directory never
    // load React client components outside Next.js.
    // biome-ignore lint/correctness/noComponentHookFactories: created once per console, when console.ts is imported, not per render
    RootLayout: async (props) => (await render()).renderRootLayout(internals, props),
    // biome-ignore lint/correctness/noComponentHookFactories: created once per console, when console.ts is imported, not per render
    ShellLayout: async (props) => (await render()).renderShellLayout(internals, props),
    // biome-ignore lint/correctness/noComponentHookFactories: created once per console, when console.ts is imported, not per render
    Page: async (props) => (await render()).renderPage(internals, props),
    // biome-ignore lint/correctness/noComponentHookFactories: created once per console, when console.ts is imported, not per render
    Loading: async () => (await render()).renderLoading(),
    // biome-ignore lint/correctness/noComponentHookFactories: created once per console, when console.ts is imported, not per render
    NotFound: async () => (await render()).renderNotFound(internals),
    metadata: async () => (await render()).renderMetadata(internals),
    pageMetadata: async (props) => (await render()).renderPageMetadata(internals, props.params),
    viewport: { width: "device-width", initialScale: 1 },
    api: { GET: api, POST: api, PUT: api, PATCH: api, DELETE: api },
    proxy: (request) => consoleProxy(internals, request),
    start: () => startConsole(internals),
    routes: () => [...table.routes],
  };
  registerConsole(cp, internals);
  running = internals;
  return cp;
}

/** The console this process serves. A process serves one console; the last one created wins, as in tests. */
let running: ConsoleInternals | null = null;

/**
 * The current request's access, for a module's own server actions and route handlers, which can't receive the page's
 * `context.access` (functions aren't serializable) and can't import the product's console. It needs a session in an
 * org, and with `appId`, the access is scoped to that App, where feature 004's loader also applies the module gates.
 * With `module`, `access.audit` records only that module's events (feature 011), as the access module pages receive.
 */
export async function consoleAccess(scope: { appId?: string; module?: string } = {}): Promise<Access> {
  if (!running) throw new Error("consoleAccess: no console has been created in this process.");
  const access = scope.appId ? await appAccess(running, scope.appId) : await getAccess(running.authz, { appId: null });
  return scope.module ? bindAccess(access, scope.module) : access;
}

/**
 * An App's access acts in the App's own org (feature 013, research R4): a server action can't name its page's org with
 * `x-core-platform-org`, and the session's last-used org may be another one, opened in another tab. The person must
 * still be able to enter the App's org; otherwise the App is not found, as for an App in an org they're not in.
 */
async function appAccess(internals: ConsoleInternals, appId: string): Promise<Access> {
  const identity = await requireSession(internals.auth, {});
  const { db } = directoryInternalsOf(internals.directory);
  const [app] = z.uuid().safeParse(appId).success
    ? await db
        .select({ orgId: appTable.orgId })
        .from(appTable)
        .where(and(eq(appTable.id, appId), isNull(appTable.removedAt)))
        .limit(1)
    : [];
  const entry =
    app && identity.principal.type === "user"
      ? await orgEntry(internalsOf(internals.auth), {
          userId: identity.principal.userId,
          orgId: app.orgId,
          ssoProviderId: identity.ssoProviderId ?? null,
        })
      : "not-found";
  if (!app || entry !== "ok") {
    // Loaded here, as requireApp does: seeds and tests load this module outside Next.js.
    const { notFound } = await import("next/navigation");
    return notFound();
  }
  return createAccess(authzInternalsOf(internals.authz), { ...identity, orgId: app.orgId }, { appId });
}

export { consoleInternalsOf } from "./internals";
