/**
 * The console's layouts, page, loading and not-found states (feature 007, research R6, R10, R11). The page enforces
 * every gate through the cached request resolution; the shell layout only renders what that resolution allows.
 */
import "server-only";

import { cache, type ReactNode } from "react";

import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import type { Metadata } from "next";

import { ForgotPasswordScreen } from "../../platform/auth/forgot-password-screen";
import { NoOrgScreen } from "../../platform/auth/no-org-screen";
import { ResetPasswordScreen } from "../../platform/auth/reset-password-screen";
import { SignInScreen } from "../../platform/auth/sign-in-screen";
import { SignUpScreen } from "../../platform/auth/sign-up-screen";
import { VerifyEmailScreen } from "../../platform/auth/verify-email-screen";
import { AccessProvider } from "../../platform/authz/access-provider";
import { AppSettingsScreen } from "../../platform/directory/app-settings-screen";
import { InvitationScreen } from "../../platform/directory/invitation-screen";
import { NoAccessScreen } from "../../platform/directory/no-access-screen";
import { CreateOrgScreen, OrgDeletionScreen } from "../../platform/directory/org-screens";
import { Breadcrumbs } from "../../platform/shell/breadcrumbs";
import { CommandPalette, type PaletteItem } from "../../platform/shell/command-palette";
import { ConsoleContextProvider } from "../../platform/shell/console-context";
import { ConsoleHeader } from "../../platform/shell/console-header";
import { ConsoleSidebar } from "../../platform/shell/console-sidebar";
import { HomeTabs } from "../../platform/shell/home-tabs";
import { LicenseNotices } from "../../platform/shell/license-notices";
import { LockedScreen } from "../../platform/shell/locked-screen";
import { ModuleUnavailableScreen } from "../../platform/shell/module-unavailable-screen";
import { ReadOnlyNotice } from "../../platform/shell/read-only-notice";
import { SetupScreen } from "../../platform/shell/setup-screen";
import { TamperNotice } from "../../platform/shell/tamper-notice";
import { ThemeToggle } from "../../platform/shell/theme-toggle";
import {
  BrandProvider,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  SidebarInset,
  SidebarProvider,
  Skeleton,
  ThemeProvider,
  Toaster,
  TooltipProvider,
} from "../../ui/index";
import { requireSession, resolveSessionIdentity } from "../auth/identity";
import { getEnabledProviders, getSignInMethods, getSignInOptions } from "../auth/social";
import { type Access, accessContext, bindAccess, snapshotFor } from "../authz/access";
import { featureProblem } from "../authz/loader";
import { accentForeground } from "../directory/accent";
import { directoryInternalsOf } from "../directory/internals";
import { getPreferences } from "../directory/me";
import { orgCreationAllowed, orgOwners } from "../directory/orgs";
import { unlicensedView } from "../extensions/license-view";
import type { ConsoleInternals } from "./internals";
import { adminScreen, settingsScreen } from "./platform-pages";
import { type Resolution, resolveRequest, type ShellData } from "./resolve";
import type { AdminItem } from "./routes";
import type { SearchParams } from "./types";

type PathParams = Promise<{ path?: string[] }>;

/** The address's segments, percent-encoded as in the URL, for resolveRequest's cache key. */
async function pathKey(params: PathParams): Promise<string> {
  const { path } = await params;
  return (path ?? []).map((segment) => encodeURIComponent(segment)).join("/");
}

/** The query string, which the proxy forwards because layouts don't receive search params. */
export const SEARCH_HEADER = "x-core-platform-search";

/**
 * The request's resolution, kept for the not-found page. A not-found must answer 404, so it's raised before anything
 * streams (research R6), and the root not-found page, which Next.js renders outside the segment's layout, draws the
 * shell from this.
 */
const requestState = cache(() => ({ resolution: null as Resolution | null }));

async function resolve(internals: ConsoleInternals, params: PathParams): Promise<Resolution> {
  const search = (await headers()).get(SEARCH_HEADER) ?? "";
  const resolution = await resolveRequest(internals, await pathKey(params), search.startsWith("?") ? search : "");
  requestState().resolution = resolution;
  return resolution;
}

/**
 * The org's accent in light mode (FR-031, research R14): theme tokens set from a validated "#rrggbb" stored value, so no
 * markup can be injected and the token check doesn't apply. Dark mode keeps the product's accent.
 */
function OrgAccent({ accent }: { accent: string }) {
  if (!/^#[0-9a-f]{6}$/.test(accent)) return null;
  const text = accentForeground(accent);
  const css = `html:not(.dark){--primary:${accent};--primary-foreground:${text};--sidebar-primary:${accent};--sidebar-primary-foreground:${text};--ring:${accent}}`;
  return <style data-org-accent="">{css}</style>;
}

const plain = ({ label, href, current }: { label: string; href: string; current: boolean }) => ({
  label,
  href,
  current,
});

const withShell = (resolution: Resolution): ShellData | null =>
  "shell" in resolution ? (resolution.shell ?? null) : null;

/** The brand's name as an attribute value, so a product can scope a theme to its brand: "Second Product" → "second-product". */
function brandSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** The signed-in person's saved theme and density (feature 005), or null when signed out or unavailable. */
async function preferencesOf(internals: ConsoleInternals) {
  try {
    const identity = await resolveSessionIdentity(internals.auth, await headers());
    if (identity?.principal.type !== "user") return null;
    return await getPreferences(identity, internals.directory);
  } catch {
    return null;
  }
}

export async function renderRootLayout(
  internals: ConsoleInternals,
  { children, className }: { children: ReactNode; className?: string },
) {
  const preferences = await preferencesOf(internals);
  const density = preferences?.density ?? "compact";
  // Comfortable density widens the spacing scale every utility uses (FR-024): a token override, not new styles.
  const style = density === "comfortable" ? ({ "--spacing": "0.3rem" } as never) : undefined;
  return (
    <html
      lang="en"
      suppressHydrationWarning
      data-density={density}
      data-brand={brandSlug(internals.brand.name)}
      style={style}
    >
      <body className={`bg-background text-foreground min-h-svh antialiased ${className ?? ""}`.trim()}>
        <ThemeProvider defaultMode={preferences?.theme ?? "system"}>
          <TooltipProvider>
            <BrandProvider brand={internals.brand}>
              {children}
              <Toaster />
            </BrandProvider>
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}

function paletteItems(shell: ShellData): PaletteItem[] {
  const app = shell.app ? `${shell.app.name}` : "";
  return [
    ...shell.modules.flatMap((module) =>
      module.items.map((item) => ({
        group: "Pages",
        label: item.label,
        href: item.href,
        detail: `${module.label} · ${app}`,
      })),
    ),
    ...(shell.homeTabs ?? []).map((tab) => ({
      group: "Pages",
      label: `${tab.label} home`,
      href: tab.href,
      detail: app,
    })),
    ...shell.admin.flatMap((group) =>
      group.items.map((item) => ({ group: "Admin", label: item.label, href: item.href, detail: group.group })),
    ),
    ...shell.settings.map((item) => ({ group: "Settings", label: item.label, href: item.href })),
  ];
}

export async function renderShellLayout(
  internals: ConsoleInternals,
  { children, params }: { children: ReactNode; params: PathParams },
) {
  const resolution = await resolve(internals, params);
  // Redirects and not-found are decided here, before the response starts, so they answer 307 and 404 (Principle II).
  if (resolution.outcome === "redirect") redirect(resolution.to);
  if (resolution.outcome === "not-found") notFound();
  const shell = withShell(resolution);
  if (!shell) return <>{children}</>;
  return shellFrame(internals, shell, children);
}

async function shellFrame(internals: ConsoleInternals, shell: ShellData, children: ReactNode) {
  const open = (await cookies()).get("sidebar_state")?.value !== "false";
  const links = [
    ...(internals.brand.links?.docs ? [{ label: "Documentation", href: internals.brand.links.docs }] : []),
    ...(internals.brand.links?.support ? [{ label: "Support", href: internals.brand.links.support }] : []),
  ];
  return (
    <ConsoleContextProvider
      orgId={shell.org.id}
      orgName={shell.org.name}
      orgMode={shell.orgMode}
      appId={shell.inApp ? (shell.app?.id ?? null) : null}
      lastAppId={shell.lastAppId}
      lastOrgId={shell.lastOrgId}
    >
      <AccessProvider
        capabilities={{ at: "", allowed: {} }}
        modules={Object.fromEntries(
          internals.modules.map((module) => [
            module.id,
            { state: shell.moduleStates[module.id] ?? "off", label: module.label },
          ]),
        )}
      >
        {internals.brand.orgCustomization && shell.org.accent ? <OrgAccent accent={shell.org.accent} /> : null}
        <SidebarProvider defaultOpen={open} style={{ "--sidebar-width": "calc(var(--spacing) * 68)" } as never}>
          <ConsoleSidebar
            brand={{ orgLogo: internals.brand.orgCustomization ? shell.org.logo : null }}
            org={shell.org}
            app={shell.app}
            modules={shell.modules.map((module) => ({
              id: module.id,
              label: module.label,
              icon: <module.icon className="size-4" />,
              accent: module.accent,
              items: module.items.map((item) => ({
                label: item.label,
                href: item.href,
                current: item.current,
                icon: item.icon ? <item.icon className="size-4" /> : undefined,
              })),
            }))}
            admin={shell.admin.map((group) => ({ group: group.group, items: group.items.map(plain) }))}
            settings={shell.settings.map(plain)}
            user={{ ...shell.user, image: null }}
            links={links}
            orgMode={shell.orgMode}
          />
          <SidebarInset className="min-w-0 overflow-x-clip">
            <ConsoleHeader
              breadcrumbs={<Breadcrumbs items={shell.crumbs} />}
              palette={<CommandPalette items={paletteItems(shell)} orgSlug={shell.org.slug} orgBase={shell.org.base} />}
              actions={<ThemeToggle />}
            />
            {shell.licenseNotices.length ? (
              <LicenseNotices notices={shell.licenseNotices} manageHref={licenseHref(shell)} />
            ) : null}
            {shell.tamper ? (
              <TamperNotice
                count={shell.tamper.count}
                latestAt={shell.tamper.latestAt}
                auditHref={`${shell.org.base}/admin/security/audit?action=platform:trust:tamper-detected`}
              />
            ) : null}
            <div className="min-h-0 min-w-0 flex-1 p-4 md:p-6" data-testid="console-content">
              {children}
            </div>
          </SidebarInset>
        </SidebarProvider>
      </AccessProvider>
    </ConsoleContextProvider>
  );
}

/** Admin › General Settings › License and modules (feature 009). */
const licenseHref = (shell: ShellData) => `${shell.org.base}/admin/general/license`;

/** A paid module's unavailable screen, with its text and links (feature 009, FR-020 to FR-023, FR-032). */
async function unavailableScreen(
  internals: ConsoleInternals,
  resolution: Extract<Resolution, { outcome: "unavailable" }>,
) {
  const { module, variant, shell } = resolution;
  const href = module.upgrade?.href ?? internals.brand.links?.sales;
  const needsOwners = variant === "no-seat" || (variant !== "over-limit" && !href);
  const owners = needsOwners
    ? await orgOwners(directoryInternalsOf(internals.directory).db, shell.org.id).catch(() => [])
    : [];
  return (
    <ModuleUnavailableScreen
      module={module.id}
      label={module.label}
      variant={variant}
      description={module.description}
      {...(module.upgrade ? { upgrade: module.upgrade } : {})}
      {...(internals.brand.links?.sales ? { salesHref: internals.brand.links.sales } : {})}
      manageHref={shell.canManageLicense ? licenseHref(shell) : null}
      endedAt={shell.licenseTerms[module.id]?.endsAt ?? null}
      admins={owners
        .map((owner) => ({ name: owner.name || owner.email }))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 5)}
    />
  );
}

/**
 * An extension's Admin page (feature 012, research R10, FR-026). Without a license for its feature, a page declared
 * "upgrade" shows the upgrade screen, and one declared "read-only" opens with the read-only notice; its `change` actions
 * are refused by the license gate either way, and it gets the license state to disable its controls.
 */
async function extensionAdminScreen(
  internals: ConsoleInternals,
  access: Access,
  org: { id: string; slug: string; name: string; base: string },
  route: AdminItem,
  searchParams: SearchParams,
  shell: ShellData,
): Promise<ReactNode> {
  const { id, feature, item } = route.extension as NonNullable<AdminItem["extension"]>;
  const snapshot = await snapshotFor(accessContext(access).internals, org.id);
  const licensed = !feature || featureProblem(snapshot, feature, "change") === null;
  if (!licensed && (await unlicensedView(item, org.id)) === "upgrade") {
    return (
      <ModuleUnavailableScreen
        module={feature ?? id}
        label={route.label}
        variant="upgrade"
        {...(internals.brand.links?.sales ? { salesHref: internals.brand.links.sales } : {})}
        manageHref={shell.canManageLicense ? licenseHref(shell) : null}
      />
    );
  }
  const Page = (await item.load()).default;
  const page = (
    <Page
      context={{ access, org, module: id, href: (path: string) => `${org.base}/admin/${route.path}/${path}` }}
      params={{}}
      searchParams={searchParams}
      license={{ feature, licensed, canChange: licensed }}
    />
  );
  if (licensed) return page;
  return (
    <>
      <ReadOnlyNotice label={route.label} manageHref={shell.canManageLicense ? licenseHref(shell) : null} />
      {page}
    </>
  );
}

/** The read-only notice above a read-only module's pages (feature 009, FR-016). */
function readOnly(
  shell: ShellData,
  module: { id: string; label: string },
  children: ReactNode,
  state = shell.moduleStates[module.id],
): ReactNode {
  if (state !== "read-only") return children;
  return (
    <>
      <ReadOnlyNotice
        label={module.label}
        lockedAt={shell.licenseTerms[module.id]?.lockedAt ?? null}
        manageHref={shell.canManageLicense ? licenseHref(shell) : null}
      />
      {children}
    </>
  );
}

function identityScreen(internals: ConsoleInternals, resolution: Extract<Resolution, { outcome: "identity" }>) {
  const passwordSignIn = getSignInMethods(internals.auth).includes("email");
  const signIn = (
    <SignInScreen
      providers={getEnabledProviders(internals.auth)}
      signInOptions={getSignInOptions(internals.auth)}
      passwordSignIn={passwordSignIn}
    />
  );
  // With email off, the password screens show the ways to sign in that are on.
  if (!passwordSignIn && ["sign-up", "forgot-password", "reset-password"].includes(resolution.screen)) return signIn;
  switch (resolution.screen) {
    case "sign-in":
      return signIn;
    case "sign-up":
      return <SignUpScreen />;
    case "verify-email":
      return <VerifyEmailScreen />;
    case "forgot-password":
      return <ForgotPasswordScreen />;
    case "reset-password":
      return <ResetPasswordScreen />;
    case "no-org":
      return <NoOrgScreen />;
    case "invite":
      return (
        <main className="mx-auto flex min-h-svh max-w-xl flex-col justify-center gap-4 p-6">
          <InvitationScreen
            token={resolution.params.token ?? ""}
            paths={{ home: "/" }}
            passwordSignIn={getSignInMethods(internals.auth).includes("email")}
          />
        </main>
      );
    default:
      return null;
  }
}

export async function renderPage(
  internals: ConsoleInternals,
  props: { params: PathParams; searchParams: Promise<SearchParams> },
): Promise<ReactNode> {
  const resolution = await resolve(internals, props.params);
  switch (resolution.outcome) {
    case "redirect":
      return redirect(resolution.to);
    case "not-found":
      return notFound();
    case "identity":
      if (resolution.screen === "create-org") {
        await requireSession(internals.auth, { returnTo: "/orgs/new" });
        if (!orgCreationAllowed(internals.directory)) notFound();
        return (
          <main className="mx-auto flex min-h-svh max-w-xl flex-col justify-center gap-4 p-6">
            <CreateOrgScreen />
          </main>
        );
      }
      return identityScreen(internals, resolution);
    case "org-deletion":
      return (
        <main className="mx-auto flex min-h-svh max-w-xl flex-col justify-center gap-4 p-6">
          <OrgDeletionScreen orgId={resolution.org.id} />
        </main>
      );
    case "setup":
      return <SetupScreen />;
    case "locked":
      return <LockedScreen orgName={resolution.org.name} />;
    case "unavailable":
      return unavailableScreen(internals, resolution);
    case "no-access":
      return (
        <NoAccessScreen admins={resolution.admins} settingsHref={`${resolution.shell.org.base}/settings/profile`} />
      );
    case "org-home":
      return (
        <Card className="mx-auto max-w-lg">
          <CardHeader>
            <CardTitle>
              {resolution.shell.orgMode === "single" ? internals.brand.name : resolution.shell.org.name}
            </CardTitle>
            <CardDescription>
              {resolution.shell.orgMode === "single"
                ? "You don't have access to any App yet."
                : "You don't have access to any App in this org yet."}
            </CardDescription>
          </CardHeader>
          {resolution.shell.admin.length ? (
            <CardContent>
              <Button asChild variant="outline">
                <a href={resolution.shell.admin[0]?.items[0]?.href}>Open Admin</a>
              </Button>
            </CardContent>
          ) : null}
        </Card>
      );
    case "allowed":
      return renderAllowed(internals, resolution, await props.searchParams);
    default:
      return notFound();
  }
}

async function renderAllowed(
  internals: ConsoleInternals,
  resolution: Extract<Resolution, { outcome: "allowed" }>,
  searchParams: SearchParams,
): Promise<ReactNode> {
  const { route, shell, access } = resolution;
  const org = { id: shell.org.id, slug: shell.org.slug, name: shell.org.name, base: shell.org.base };
  const app = shell.inApp && shell.app ? shell.app : null;
  const appBase = app ? `${org.base}/${app.slug}` : "";
  switch (route.kind) {
    case "settings":
      return settingsScreen(route.item.path, {
        passwordSignIn: getSignInMethods(internals.auth).includes("email"),
      });
    case "admin":
      if (route.item.extension) return extensionAdminScreen(internals, access, org, route.item, searchParams, shell);
      return adminScreen(internals, access, org, route.item.path);
    case "module-admin": {
      const Page = (await route.item.load()).default;
      return readOnly(
        shell,
        route.module,
        <Page
          context={{
            access: bindAccess(access, route.module.id),
            org,
            module: route.module.id,
            href: (path) => `${org.base}/admin/m/${route.module.id}/${path}`,
          }}
          params={route.params}
          searchParams={searchParams}
        />,
        shell.orgModuleStates[route.module.id],
      );
    }
    case "app-home":
    case "dashboard": {
      if (!app) return notFound();
      const tabs = <HomeTabs appId={app.id} tabs={shell.homeTabs ?? []} />;
      if (route.kind === "app-home") {
        const Landing = (await internals.landing()).default;
        return (
          <>
            {tabs}
            <Landing context={{ access, org, app, href: (path) => `${appBase}/${path}` }} />
          </>
        );
      }
      const dashboard = route.module.dashboard;
      if (!dashboard) return notFound();
      const Dashboard = (await dashboard.load()).default;
      return readOnly(
        shell,
        route.module,
        <>
          {tabs}
          <Dashboard
            context={{
              access: bindAccess(access, route.module.id),
              org,
              app,
              module: route.module.id,
              href: (path) => `${appBase}/${route.module.id}/${path}`,
            }}
            params={{}}
            searchParams={searchParams}
          />
        </>,
      );
    }
    case "app-settings": {
      if (!app) return notFound();
      const capabilities = await access.capabilities(
        ["platform:app:manage", "platform:member:manage", "platform:role:assign"],
        { type: "platform::App", id: app.id },
      );
      const moduleTabs = Object.fromEntries(
        internals.modules.flatMap((module) => (module.settingsTab ? [[module.id, module.settingsTab]] : [])),
      );
      return (
        <AccessProvider capabilities={capabilities}>
          <AppSettingsScreen
            appId={app.id}
            initialTab={route.tab}
            moduleTabs={moduleTabs}
            readOnlyModules={internals.modules
              .filter((module) => shell.moduleStates[module.id] === "read-only")
              .map((module) => module.id)}
            paths={{ apps: `${org.base}/admin/org/apps`, roles: `${org.base}/admin/security/roles` }}
          />
        </AccessProvider>
      );
    }
    case "module-page": {
      if (!app) return notFound();
      const Page = (await route.page.load()).default;
      const context = {
        access: bindAccess(access, route.module.id),
        org,
        app,
        module: route.module.id,
        href: (path: string) => `${appBase}/${route.module.id}/${path}`,
      };
      return readOnly(
        shell,
        route.module,
        <Page context={context} params={route.params} searchParams={searchParams} />,
      );
    }
    default:
      return notFound();
  }
}

export async function renderLoading() {
  return (
    <div role="status" aria-label="Loading" className="flex flex-col gap-3">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-32 w-full" />
      <Skeleton className="h-32 w-full" />
    </div>
  );
}

export async function renderNotFound(internals: ConsoleInternals) {
  let resolution = requestState().resolution;
  if (!resolution) {
    // Next.js renders the not-found page apart from the segment that called notFound(), so it resolves the address
    // again from the path the proxy forwards. That's the same cached resolution the page had.
    const request = await headers();
    const path = request.get("x-core-platform-path");
    if (path?.startsWith("/")) {
      const search = request.get(SEARCH_HEADER) ?? "";
      resolution = await resolveRequest(
        internals,
        path.slice(1).replace(/\/$/, ""),
        search.startsWith("?") ? search : "",
      );
    }
  }
  const shell = withShell(resolution ?? { outcome: "not-found", shell: null });
  const card = notFoundCard();
  return shell ? shellFrame(internals, { ...shell, title: "Not found" }, card) : <main className="p-6">{card}</main>;
}

function notFoundCard() {
  return (
    <Card className="mx-auto mt-8 max-w-lg" data-testid="console-not-found">
      <CardHeader>
        <CardTitle>Page not found</CardTitle>
        <CardDescription>This page doesn't exist, or you don't have access to it.</CardDescription>
      </CardHeader>
      <CardContent>
        <Button asChild variant="outline">
          <a href="/">Go home</a>
        </Button>
      </CardContent>
    </Card>
  );
}

export async function renderMetadata(internals: ConsoleInternals): Promise<Metadata> {
  const { brand } = internals;
  return {
    title: brand.name,
    ...(brand.tagline ? { description: brand.tagline } : {}),
    ...(brand.favicon ? { icons: { icon: brand.favicon } } : {}),
    robots: { index: false, follow: false },
  };
}

export async function renderPageMetadata(internals: ConsoleInternals, params: PathParams): Promise<Metadata> {
  const resolution = await resolve(internals, params);
  const shell = withShell(resolution);
  if (!shell?.title) return { title: internals.brand.name };
  const app = shell.inApp && shell.app ? shell.app : null;
  let title = shell.title;
  // A module page's own title, such as a note's name. Module code may call notFound(), so a failure keeps the nav label.
  if (resolution.outcome === "allowed" && resolution.route.kind === "module-page" && app) {
    const { route, access } = resolution;
    const loader = route.page.title;
    if (typeof loader === "function") {
      const org = { id: shell.org.id, slug: shell.org.slug, name: shell.org.name, base: shell.org.base };
      const base = `${org.base}/${app.slug}/${route.module.id}`;
      try {
        title = await loader({
          context: {
            access: bindAccess(access, route.module.id),
            org,
            app,
            module: route.module.id,
            href: (path) => `${base}/${path}`,
          },
          params: route.params,
          searchParams: {},
        });
      } catch {
        title = shell.title;
      }
    }
  }
  return { title: [title, app?.name, internals.brand.name].filter(Boolean).join(" · ") };
}
