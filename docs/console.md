# Consoles and modules

This guide covers how a product becomes a console with `createConsole()`, and how a module adds navigation, pages, a
dashboard, Admin items and an App settings tab with `defineModule()`. A console sets up [authentication](auth.md),
[authorization](authz.md) and [the directory](directory.md) for you, and puts their screens in one shell. Every page is
checked against an authorization action, and a denied page answers "not found".

The examples below come from the repository: the reference console in [`examples/console`](../examples/console), the
Notes module in [`examples/modules/notes`](../examples/modules/notes), and the product starter in
[`examples/product`](../examples/product) ([products.md](products.md)).

## 1. Setup

### The product's files

`console.ts` is the only real code a console has:

```ts
// console.ts
import "server-only";
import { corePlatformPoolOptions, watchPool } from "@avrik-ai/core-platform/db";
import { consoleMailer, createConsole } from "@avrik-ai/core-platform/server";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { brand } from "./brand";
import { notesModule } from "./modules/notes";
import { reportsModule } from "./modules/reports";

export const cp = createConsole({
  brand,
  landing: () => import("./landing"),
  modules: [notesModule, reportsModule], // the order of the sidebar, the palette and the home tabs
  // Timeouts, and a listener so a dropped idle connection doesn't end the process (docs/database.md)
  database: drizzle(watchPool(new pg.Pool(corePlatformPoolOptions(process.env.DATABASE_URL!)))),
  auth: {
    baseURL: process.env.CORE_PLATFORM_BASE_URL!,
    secret: process.env.CORE_PLATFORM_AUTH_SECRET!,
    mailer: consoleMailer(), // development only; use sesMailer() in production
  },
  directory: { orgs: { mode: "multi", allowCreation: true } }, // leave out for a single-org installation
  reservedPaths: ["brand"], // top-level folders in public/
});
```

Every other file re-exports what `createConsole` returns. Next.js routes must be files in the product's `app/`, so one
optional catch-all route serves every page, and adding a module changes only `console.ts`:

```ts
// app/layout.tsx: import "./globals.css", and load the brand's fonts with next/font (section 5)
export const generateMetadata = cp.metadata;
export const viewport = cp.viewport;
export default function RootLayout({ children }) { return cp.RootLayout({ children, className: fonts }); }

// app/not-found.tsx
export default cp.NotFound;

// app/[[...path]]/layout.tsx
export default cp.ShellLayout;

// app/[[...path]]/page.tsx
export const dynamic = "force-dynamic";
export const generateMetadata = cp.pageMetadata;
export default cp.Page;

// app/[[...path]]/error.tsx
"use client";
export { ConsoleError as default } from "@avrik-ai/core-platform/platform";

// app/api/[...path]/route.ts: Better Auth's /api/auth and the versioned /api/core-platform/v1 API
export const { GET, POST, PUT, PATCH, DELETE } = cp.api;

// proxy.ts: Next.js reads the matcher statically, so it must be a literal
export const proxy = cp.proxy;
export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };

// instrumentation.ts
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await (await import("./console")).cp.start();
}
```

`next.config.ts` needs these two settings, as [authz.md](authz.md) explains:

```ts
// next.config.ts
const nextConfig: NextConfig = {
  transpilePackages: ["@avrik-ai/core-platform"], // the package ships TypeScript source
  serverExternalPackages: ["@cedar-policy/cedar-wasm"], // cedar-wasm loads its .wasm file from beside its own code
};
```

[`examples/console`](../examples/console) and [`examples/product/console`](../examples/product/console) have every file.

Two files are left out on purpose:

- **No `app/[[...path]]/loading.tsx`.** A segment loading state streams the page behind a Suspense boundary, so the
  response has already started with status 200 before the page runs. A module page that calls `notFound()` would then
  answer 200. Without it, the layout redirects or calls `notFound()` before anything streams, and module pages can still
  answer 404. A module streams its slow parts inside its own `<Suspense>`, as
  [`examples/console/testing/slow.tsx`](../examples/console/testing/slow.tsx) does. `cp.Loading` is still exported.
- **`not-found.tsx` is at the root, not in the segment.** The layout calls `notFound()`, and Next.js renders that with
  the parent's not-found page, without the page's params. `cp.NotFound` resolves the address again from the
  `x-core-platform-path` header the proxy forwards, and draws the shell around "Page not found" when the person may see
  the org.

### Options

| Option | |
| --- | --- |
| `brand` | `defineBrand(...)` from `./ui` (section 5). In a host console with several products' modules, the host's brand |
| `landing` | The App home's page, at `/{org}/{app}/home`. It gets `LandingPageProps` |
| `modules` | `defineModule(...)` results, at least one |
| `database` | A Drizzle node-postgres database |
| `auth` | The authentication options ([auth.md](auth.md)), without `db`, `brand` and `pages`, which the console provides: its identity pages are at fixed addresses |
| `directory` | The directory options ([directory.md](directory.md)), without `modules` and `reservedSlugs`. `orgs.mode` chooses a single-org (the default) or multi-org installation |
| `reservedPaths` | Top-level segments that org slugs can't use, such as folders in `public/` |
| `cloud` | The cloud accounts options, without `paths`, which the console provides ([cloud.md](cloud.md)). Without it, Admin › Cloud Settings is hidden |
| `licensing` | License options ([licensing.md](licensing.md)). `{ keys: false }` hides the license key controls and refuses key changes, for hosted installs |
| `extensions` | `defineExtension(...)` results, composed when the console is built ([editions.md](editions.md)) |

What `createConsole` returns also holds the platform objects, for the product's own server code:

| Field | |
| --- | --- |
| `cp.auth`, `cp.authz`, `cp.directory` | Authentication, authorization and the directory |
| `cp.cloud` | Cloud accounts, or `null` without the `cloud` option |
| `cp.licensing` | Billing grants, license notices and the installation id ([licensing.md](licensing.md)) |
| `cp.keys`, `cp.audit` | Service accounts and API keys ([keys.md](keys.md)), and the audit log ([audit.md](audit.md)) |
| `cp.orgMode` | `"single"` or `"multi"` |
| `cp.routes()` | Every address the console serves (section 3) |

### `defineModule`

`defineModule()` in `./platform` takes a module's authorization declaration and its App module unchanged, and adds what
the shell shows:

```ts
// modules/notes/module.ts
import { defineModule } from "@avrik-ai/core-platform/platform";
import { NotebookPen, NotebookTabs, StickyNote } from "lucide-react";

export const notesModule = defineModule({
  authorization: notesAuthorization,   // defineModuleAuthorization(...)
  app: notesApp,                       // defineAppModule(...), optional
  icon: NotebookPen,
  accent: "#2563eb",
  nav: [
    { label: "Notes", icon: StickyNote, page: "notes", action: "notes:note:read" },
    { label: "Notebooks", icon: NotebookTabs, page: "notebooks", action: "notes:notebook:read" },
  ],
  pages: {
    notes: { action: "notes:note:read", load: () => import("./pages/list") },
    "notes/new": { action: "notes:note:create", load: () => import("./pages/new"), title: "New note" },
    "notes/[id]": {
      action: "notes:note:read",
      load: () => import("./pages/detail"),
      title: async (props) => (await import("./pages/detail")).noteTitle(props),
    },
    notebooks: { action: "notes:notebook:read", load: () => import("./pages/notebooks") },
  },
  dashboard: { action: "notes:note:read", label: "Notes", load: () => import("./pages/dashboard") },
  admin: [
    { label: "Retention", path: "retention", action: "notes:retention:manage", load: () => import("./pages/retention") },
  ],
  settingsTab: NotesSettingsTab,
});
```

| Field | |
| --- | --- |
| `authorization` | The module's authorization declaration, from `defineModuleAuthorization()` ([authz.md](authz.md)). It gives the module's id, version and label |
| `app` | The module's App declaration, from `defineAppModule()` ([directory.md](directory.md)), for the description, `license` and settings. Its id must match. The label comes from here when set |
| `icon` | A component that takes `className`, such as a lucide-react icon. It's rendered on the server |
| `accent` | Optional `#rrggbb`, for the module's nav entry only (section 5) |
| `nav` | `{ label, icon?, page, action }`. `page` names a key of `pages` |
| `pages` | Keyed by pattern: literal segments, `[param]`, and a final `[...rest]`. Each has `action`, `load` and an optional `title`, a string or a function of the page props. `title` sets the last breadcrumb and the browser tab, and defaults to the label of the nav item that opens the page |
| `dashboard` | `{ action, label?, load }`, a tab on the App home |
| `admin` | `{ label, path, action, load }`, org-level pages in the module's own Admin group. `path` is a pattern like a page's |
| `settingsTab` | A `"use client"` component that takes `ModuleSettingsTabProps`, used instead of the generic settings form. Needs `app.settings` |
| `upgrade` | Paid modules only: `{ text?, href?, label? }` for the upgrade screen. `text` is up to 500 characters, `href` an https URL or a path in this console, and `label` (up to 60 characters) defaults to "Learn more" |

Every `load` is a dynamic import, so opening one page loads no other page's server code.

A paid module declares `license: { required: true }` in its App module, as
[`examples/modules/reports`](../examples/modules/reports) does. `createConsole` copies it into the module's
authorization declaration, which turns on the entitlement gate for its actions ([authz.md](authz.md)). Its license comes
from the org's key, the installation's key or a billing grant ([licensing.md](licensing.md)).

### Mistakes fail the build

`defineModule` and `createConsole` throw `ConsoleDeclarationError`, with `module` (or `null` for the console) and a
plain-language `problem`. They run when `console.ts` is first imported, which happens during `next build` and at server
start, so a mistake fails the build.

- **`defineModule`**: no id; a reserved id (`home`, `settings` or `m`); a module with settings whose id is one of the
  App settings' built-in tabs (`general`, `members` or `modules`); an App module with another id; an accent that isn't
  `#rrggbb`; `settingsTab` without `app.settings`; `upgrade` on a module that isn't paid, or with text or a link that
  breaks its rules; a bad page pattern; two pages or Admin items that match the same addresses; a nav item that names
  an undeclared page.
- **`createConsole`**: no modules; two modules with one id; an action that no module or the platform declares; a page,
  nav item or dashboard action that applies to nothing in an App; an Admin item action that applies to nothing at the
  org; and the authorization layer's checks across modules.

A literal segment beats `[param]`, which beats `[...rest]`, so `notes/new` and `notes/[id]` don't clash.

## 2. Module code

### Page props

Module pages, dashboards and Admin pages are server components. Their props types are in `./server`, because they hold
an `Access`:

```ts
type ConsoleContext = {
  access: Access;                            // scoped to the request's App
  org: { id: string; slug: string; name: string };
  app: { id: string; slug: string; name: string };
  module: string;
  href(path: string): string;                // an address in this module and App: href("notes/123")
};
type ModulePageProps = {
  context: ConsoleContext;
  params: Record<string, string | string[]>;
  searchParams: SearchParams;
};
type ModuleAdminPageProps = { context: Omit<ConsoleContext, "app">; params; searchParams }; // org-level, no App
type LandingPageProps = { context: Omit<ConsoleContext, "module"> };
```

`params` holds the pattern's parameters, decoded: `params.id` for `notes/[id]`, and an array for `[...rest]`.

### Module code authorizes its own resources

The page's `action` is only the coarse gate. The console checks it on a probe: a resource of the action's own type,
with id `*`, in the current App, or at the org for Admin items. A probe has no attributes, so only unconditional permits
allow it, and a Deny with a condition doesn't apply to it. An attribute declared `required` isn't asked of a probe. A person whose only permits have conditions, such as "only shared notes", is refused the page. That fails
closed.

The page then authorizes every resource it reads or changes:

```ts
// modules/notes/data.ts
export async function getNote(context: Pick<ConsoleContext, "access" | "app">, id: string) {
  const [row] = await notesDb().select().from(noteRows)
    .where(and(eq(noteRows.id, id), eq(noteRows.appId, context.app.id))).limit(1);
  if (!row) notFound();
  await context.access.authorize("notes:note:read", noteRef(row)); // notFound() on deny
  return row;
}

export async function listNotes(context: Pick<ConsoleContext, "access" | "app">) {
  const rows = await notesDb().select().from(noteRows).where(eq(noteRows.appId, context.app.id)).limit(200);
  return context.access.filter("notes:note:read", rows, noteRef);
}
```

`notFound()` from module code answers 404 inside the shell. A `title` function that fails keeps the nav label.

### Server actions and route handlers: `consoleAccess()`

A server action can't receive the page's `context.access`, because functions aren't serializable. Module code also
can't import the product's `console.ts`, because the same module runs in any console. `consoleAccess()` in `./server`
gives the request's access from the console this process serves:

```ts
// modules/notes/actions.ts
"use server";
import { consoleAccess } from "@avrik-ai/core-platform/server";

export async function createNoteAction(formData: FormData) {
  const data = input.parse(Object.fromEntries(formData));
  const access = await consoleAccess({ appId: data.appId });
  const note = await createNote(access, data.appId, data); // authorizes notes:note:create first
  redirect(`${data.base}/${note.id}`);
}
```

It needs a session in an org, and sends anyone else to sign-in. With `appId`, the access is scoped to that App, acts in
that App's org, and applies the module gates. An App that doesn't exist, or whose org the person can't enter, is not
found. A process serves one console; when several are created, as in tests, the last one wins.

### Recording module events: `access.audit.record`

A module records its own declared events ([authz.md](authz.md), "Recording module events") through the access. The
access that a module's pages, dashboard and Admin pages receive is bound to the module, so it records only that
module's events. In a server action, pass `module` to `consoleAccess`:

```ts
// modules/notes/actions.ts
export async function exportNoteAction(appId: string, noteId: string) {
  const access = await consoleAccess({ appId, module: "notes" });
  const note = await getNote({ access, app: { id: appId } }, noteId); // authorizes notes:note:read
  await access.audit.record({
    action: "notes:note:export",
    resource: { type: "notes::Note", id: note.id, appId: note.appId },
    details: { length: note.body.length },
  });
  return { title: note.title, body: note.body };
}
```

The person or API key behind the request, the org, the App, the module and the time come from the request, never from
the arguments. `record` resolves once the event is written, and rejects with `EventRefusedError` (its `reason` says
why) or `AuditWriteError`. Record the event before you hand over what it describes, as the Notes example does, so a
failure to record stops the work.

### Client views load through `next/dynamic`

Turbopack merges the client components of one route into shared chunks. Every module page is behind the console's one
catch-all route, so without this, opening any module's page downloads every module's client views. Load each view
through `next/dynamic` from a small client file, and each becomes its own chunk, fetched only when rendered:

```tsx
// modules/notes/views/lazy.tsx
"use client";
import dynamic from "next/dynamic";

export const NotesTable = dynamic(() => import("./notes-table").then((module) => module.NotesTable));
export const NoteDetail = dynamic(() => import("./note-detail").then((module) => module.NoteDetail));
```

Pages import views from `lazy.tsx`. The example modules keep client views in `views/` (props only, no data access) and
server pages in `pages/` (they load data and authorize). The end-to-end test `tests/console-e2e/bundles.spec.ts` checks
that opening one module's page doesn't download another module's views.

### Controls: `AccessProvider` and `Gate`

The shell wraps every page in an `AccessProvider` from `./platform`, with each module's state in the current App:

```ts
type ModuleStates = Record<string, {
  state: "on" | "off" | "not-licensed" | "locked" | "read-only" | "no-seat" | "over-limit";
  label: string;
}>;
```

A page's own `AccessProvider` passes only `capabilities`, and inherits the module states from the shell's. When an
action isn't allowed and its module (the action's prefix) isn't usable, `Gate` explains the module's state instead of
the general reason, for example "Notes is off in this App." or "Reports isn't included in your org's plan."
Capabilities still decide whether the control is enabled.

```tsx
const capabilities = await context.access.capabilities(["notes:note:delete"], noteRef(note));
return (
  <AccessProvider capabilities={capabilities}>
    <Gate action="notes:note:delete"><DeleteButton /></Gate>
  </AccessProvider>
);
```

### Data and requests

- **Data**: a module keeps its data in its own Postgres schema, with its own migrations, run after the platform's
  ([database.md](database.md)). [`examples/modules/notes`](../examples/modules/notes) has a `notes` schema, and
  `pnpm example:migrate` runs its migrations.
- **The org header**: a request from a page names the page's org with the `x-core-platform-org` header. A session
  request then acts in that org once the person may enter it, whatever org another tab used last. A request that names
  an org the person can't enter acts in none, so its routes are not found. A request that names no org acts in the
  session's last-used org. Platform screens send the header. A module's or extension's client components send it with
  `useConsoleFetch()` from `./platform`, and `authorizeRequest` then authorizes in that org.

## 3. Routing

The addresses below are a multi-org installation's. A single-org installation, the default, leaves out `/{org}`, so
its addresses are `/admin/…`, `/settings/…` and `/{app}/…`, and `/` is the org's home. It has no `/orgs/new` and no
deletion page. See [Single-org and multi-org installations](directory.md#single-org-and-multi-org-installations) for
the rest, including the setup screen shown before the org exists.

### Addresses

| Address | Contents |
| --- | --- |
| `/sign-in`, `/sign-up`, `/verify-email`, `/forgot-password`, `/reset-password`, `/no-org`, `/invite/{token}`, `/orgs/new` | The identity screens, without the shell. `/orgs/new` only where people may create orgs |
| `/` | Redirects to the last-used org the person can still enter, else their most recently used one, else `/no-org` |
| `/{org}` | Redirects to the App to land in, or shows "no access yet" in the shell |
| `/{org}/settings/{item}` | The Settings menu |
| `/{org}/admin/{group}/{item}` | The Admin menu |
| `/{org}/admin/m/{module}/{path}` | Modules' Admin items |
| `/{org}/deletion`, `/orgs/{id}/deletion` | The "scheduled for deletion" page |
| `/{org}/{app}` | Redirects to the home tab last opened in this App |
| `/{org}/{app}/home`, `/{org}/{app}/home/{module}` | The landing page, and each module's dashboard tab |
| `/{org}/{app}/settings/{tab}` | App settings: `general` (also at `/{org}/{app}/settings`), `members`, `modules`, or a module id |
| `/{org}/{app}/{module}` | Redirects to the module's first nav item the person may open |
| `/{org}/{app}/{module}/{path}` | Module pages |

Addresses name the org, so a shared link opens in the right org. Org and App segments are slugs.

### Reserved names

Platform segments would shadow real records, so they're refused where records are created:

- **Org slugs**: `sign-in`, `sign-up`, `verify-email`, `forgot-password`, `reset-password`, `no-org`, `invite`,
  `orgs`, `api`, `_next`, and the console's `reservedPaths`. The operator CLI refuses these too, except
  `reservedPaths`, which it doesn't know.
- **App slugs**: `settings`, `admin` and `deletion`. In a single-org installation, Apps sit at the top level, so they
  also can't take any of the org slugs above, or the org's own slug.
- **Module ids**: `home`, `settings` and `m`, refused by `defineModule`.

`createConsole` passes the slugs to the directory as `reservedSlugs`. Creating or renaming an org or App with one of
them fails with `invalid` and a message on `slug`. A record that already uses one stays in the database but can't be
reached. `cp.start()` logs each one, and renaming the record fixes it.

### Gates

The layout, the page and the metadata share one resolution per request (React's `cache()`). It runs these checks in
order and stops at the first failure:

| Check | Outcome when it fails |
| --- | --- |
| The address matches a route | Not found |
| A session (the proxy's cookie check, then the session itself) | Redirect to `/sign-in?callbackURL=<address>` |
| An active membership in the address's org | Not found (in a single-org installation, a redirect to `/no-org`). An org scheduled for deletion is not found except at its deletion page |
| The org's entry checks: the session meets the org's sign-in requirements ([auth.md](auth.md)) | Redirect to the org's sign-in provider |
| The App is reachable | Not found. When it was the App the person used last, a redirect to `/{org}?notice=app-unavailable` instead |
| The module is usable under the org's license ([licensing.md](licensing.md)) | `ModuleUnavailableScreen`, for module pages, dashboards, Admin items and settings tabs: `upgrade` when not licensed, `renew` when locked, `no-seat` without a seat, `over-limit` in an App past the module's App limit. Read-only modules open with a `ReadOnlyNotice` |
| The item's action, checked at the App or the org, with module enablement and entitlement | Not found |

A module's settings tab also needs the module on, then `platform:app:read` at the App. Identity paths need no session.
Settings items need no authorization check, because they show the person's own records.

- **`callbackURL`, not `returnTo`**: the sign-in redirect carries the address in `callbackURL`, because that's the
  parameter `SignInScreen` reads and passes to Better Auth. Only same-origin paths are kept. `/` redirects without one.
- **Status codes**: redirects and "not found" are decided in the layout, before the response starts, so they answer 307
  and 404.

### The proxy

`cp.proxy` does only optimistic cookie checks, because Next.js runs it on every request, prefetches included. It never
reads the database, and it's never the only check.

- Requests without a Better Auth session cookie go to sign-in, except identity paths, `/invite/…`, `/api/`, `/_next/`
  and files.
- It adds `x-frame-options: DENY`, `x-content-type-options: nosniff` and
  `referrer-policy: strict-origin-when-cross-origin`.
  It also adds `cross-origin-opener-policy: same-origin`, a `permissions-policy` that turns off device features
  the console doesn't use, and, on requests that came over https, `strict-transport-security`.
- It forwards the query string as `x-core-platform-search`, because layouts get no search params, and the path as
  `x-core-platform-path`, for the not-found page. Its matcher must therefore cover every page. It always replaces
  these headers, so a client can't send its own.
- It gives every page a `content-security-policy`, with a new nonce for each request. A page runs only the console's
  own scripts (Next.js puts the nonce on the ones it adds), loads styles, images and fonts from the console, sends
  requests only to it, can't be framed, and can't post a form elsewhere. So script that gets into a page some other
  way doesn't run. API routes and files don't get the policy.
  - A product's pages that need more name it: `createConsole({ contentSecurityPolicy: { connectSrc:
    ["https://api.example.com"], imgSrc: [...], scriptSrc: [...], fontSrc, styleSrc, frameSrc, formAction } })`.
  - A script a module adds itself, with `<script>` or `next/script`, needs the nonce: read it in a server component
    with `(await headers()).get("x-nonce")` and pass it as the `nonce` prop.
  - `contentSecurityPolicy: false` sends no policy, for a product that sets its own.
  - Pages are rendered for each request, which the shell's pages are already; a page built ahead of time has no nonce
    on its scripts, and wouldn't run them.

### The org of a page

The address alone chooses the org. A page for another of the person's orgs renders that org directly, and there's no
org selector. The shell then records it as the last-used org from the browser, for where `/` lands next time. A render
never changes the session, because Next.js can prefetch whole routes and link previews open addresses. When the org
has a sign-in requirement the session doesn't meet, the person goes to the org's provider instead
([auth.md](auth.md)).

### The route table

`cp.routes()` lists every address the console serves, with its module, the action it checks, and where it checks it
(`app` or `org`). Use it with `authorizationMatrix` from `./server` to test every page against every role
([authz.md](authz.md)), as `tests/console-e2e/console-matrix.spec.ts` does.

## 4. The shell

The shell has three parts:

- **Sidebar**: the brand's logo, or its mark when collapsed, and the org's logo when org customization is on (never in
  a single-org installation). Then the App switcher, the modules' navigation, the Admin groups, and a footer with the
  person, the Settings items, help links from the brand, and sign out. On narrow screens it's an off-canvas drawer.
  Its open state is kept in the `sidebar_state` cookie.
- **Header**: the sidebar trigger, breadcrumbs, the command palette button, and the theme toggle.
- **Content**: pages render here, and so do errors and "Page not found".

Every navigation renders the shell again, so menus reflect changes on the next navigation. Shell links don't prefetch:
prefetching would run gate checks and write audit records for pages nobody opened.

### Module navigation

When the console has one module, its items are shown directly. With several modules, each gets a group with the
module's icon and accent. A module is listed only when it's on in the App, and an item only when its action is allowed
there. On org-level pages, the nav shows the App the person used last.

### Settings menu

Every member sees it. These screens come from the directory ([directory.md](directory.md)).

| Item | Address | Screen |
| --- | --- | --- |
| Profile | `/{org}/settings/profile` | `ProfileScreen` |
| Preferences | `/{org}/settings/preferences` | `PreferencesScreen` |
| Account security | `/{org}/settings/security` | `AccountSecurityScreen` |
| Personal API tokens | `/{org}/settings/tokens` | `PersonalTokensScreen` |
| My access | `/{org}/settings/access` | `MyAccessScreen` |
| Organization | `/{org}/settings/organization` | `OrganizationScreen` |

### Admin menu

| Group | Item | Address | Action | Screen |
| --- | --- | --- | --- | --- |
| General Settings | General | `/{org}/admin/general` | `platform:settings:manage` | `OrgSettingsScreen`, with the accent field when the brand allows it |
| General Settings | License and modules | `/{org}/admin/general/license` | `platform:license:manage` | `LicenseScreen` |
| Organization | Org tenant | `/{org}/admin/org/tenant` | `platform:org:manage` | `OrgTenantScreen` |
| Organization | Users | `/{org}/admin/org/users` | `platform:user:manage` | `MembersScreen` |
| Organization | Teams | `/{org}/admin/org/teams` | `platform:team:manage` | `TeamsScreen` |
| Organization | Apps | `/{org}/admin/org/apps` | `platform:app:manage`, or `platform:app:create` | `AppsScreen` |
| Organization | Service accounts and API keys | `/{org}/admin/org/service-accounts` | `platform:apikey:manage` | `ServiceAccountsScreen` ([keys.md](keys.md)) |
| Security | Roles | `/{org}/admin/security/roles` | `platform:role:read` | `RolesScreen` |
| Security | Policies | `/{org}/admin/security/policies` | `platform:policy:manage` | `PermissionSetsScreen` |
| Security | Policy simulator | `/{org}/admin/security/simulator` | `platform:policy:read` | `PolicySimulatorScreen`, with an "Effective permissions" tab |
| Security | Audit log | `/{org}/admin/security/audit` | `platform:audit:read` | `AuditLogScreen` ([audit.md](audit.md)) |
| Cloud Settings | Cloud accounts | `/{org}/admin/cloud/accounts` | `platform:cloudaccount:read` | `CloudAccountsScreen` ([cloud.md](cloud.md)) |
| Cloud Settings | Connection setup | `/{org}/admin/cloud/setup` | `platform:cloudaccount:manage` | `CloudSetupScreen` |
| `{Module}` | The module's `admin` items | `/{org}/admin/m/{module}/{path}` | The item's action | The module's page |

- **Checks**: one batch decision covers every menu item, and each page checks its action again. A group is hidden when
  none of its items is allowed, and the menu is hidden when no group remains.
- **App-level actions**: an Admin page is checked at the org, but `platform:app:manage` applies only to Apps. The
  console then checks it on the App the person is in or used last. The Apps item also accepts the org-level
  `platform:app:create`, so someone who can create Apps but manages none still sees it.
- **Items granted per App**: an Admin item whose action can be granted for one App, such as Cloud accounts, Service
  accounts and API keys, and Audit log, is listed and served when the person holds it on the org or on any App they can
  reach. App admins therefore see these items for their Apps, and each shows only their Apps' records. The checks stay
  one batch decision per page.
- **Screens keep their own checks**: the item's action decides whether Users, Teams and Apps are listed. The screens
  keep their own per-record checks, which answer "not found", and get capabilities for their controls.
- **Cloud Settings** is served only when the console is given `cloud`. The cloud screens ask the server what the person
  may change. Cloud status emails link to `/{org}/admin/cloud/accounts`.
- **License and modules** shows the org's license key, the installation's, the org and installation ids, each paid
  module's stage and sources, and its seats and App use ([licensing.md](licensing.md)).
- **Module Admin items** are hidden while the module isn't licensed, and their addresses show the upgrade screen. While
  it's locked, out of seats or over its App limit, its items stay in the menus and the palette, and lead to the
  matching screen.
- **Extension Admin items** join the General Settings, Organization and Security groups at their own addresses, such as
  `/{org}/admin/security/{path}`, and are checked like the platform's items. Without a license for the extension's
  feature, an item opens read-only with a notice, or shows the upgrade screen, as the extension declares
  ([editions.md](editions.md)).
- **Reserved**: Security › Authentication (`/{org}/admin/security/authentication`) is reserved for a screen the platform
  doesn't provide yet. It's neither listed nor served, so its address is not found.

Schedule `checkExpiringKeys(cp.keys)` and `applyAuditRetention(cp.audit)` to run daily ([keys.md](keys.md),
[audit.md](audit.md)).

### Breadcrumbs, home tabs and the palette

- **Breadcrumbs**: org › App › module or menu › page. Levels that aren't pages, such as "Admin" and its groups, are
  plain text.
- **Home tabs**: "Overview" (the landing page), then the dashboard of each module that's on and allowed, in the
  console's module order. With no dashboards, there's no tab bar. The tab last opened is kept per App in the `cp_home`
  cookie, for the 50 Apps used most recently, and `/{org}/{app}` opens it.
- **Command palette**: `⌘J` or `Ctrl+J`, or `⌘K` or `Ctrl+K`. It lists the pages, Admin items and Settings items the
  menus show, then the person's Apps in the org, loaded once from `GET /me/apps` when it first opens. Orgs aren't
  listed: each is reached by its address. Results with the same name show their module and App.
- **Theme and density**: the toggle offers light, dark and system, and saves the choice to the person's preferences.
  The comfortable density preference widens the spacing scale.

### Errors

`ConsoleError` renders in the content area, so an error in one module's page leaves the shell and other modules
working. "Page not found" also renders in the shell when the person may see the org.

### The components

`ConsoleSidebar`, `ConsoleHeader`, `CommandPalette`, `Breadcrumbs`, `ThemeToggle`, `HomeTabs`, `SetupScreen`,
`ModuleUnavailableScreen` (with `ModuleNotIncludedScreen` as its deprecated alias), `ReadOnlyNotice`, `LicenseNotices`,
`LicenseScreen`, `ConsoleError` and `ConsoleContextProvider` are in `./platform`. Consoles get them through
`createConsole()`. They're exported for tests and previews: the playground renders the sidebar and palette with mock
`switchers` and `targets`, so they make no API calls.

## 5. Brand

### Fields

`defineBrand()` in `./ui` takes these fields. Only `name` is required.

| Field | Where it appears |
| --- | --- |
| `name` | Page titles (`{page} · {App} · {name}`), the sidebar when there's no logo, sign-in screens, emails |
| `tagline` | Sign-in screens, the root metadata description |
| `logo` (`light`, `dark`, `mark`) | The sidebar (`mark` when collapsed), sign-in screens, emails (made absolute from `auth.baseURL`) |
| `favicon` | Metadata `icons`. A public path or an absolute URL |
| `fonts` (`sans`, `mono`) | Family names, for emails and `core-platform brand check`. The product loads the font files |
| `email` (`fromName`, `footer`, `color`) | Authentication emails: the sender name, a footer, and the button color |
| `links` (`docs`, `support`, `terms`, `privacy`, `sales`) | The sidebar footer's help items (`docs` and `support`) and the sign-in footer (`terms` and `privacy`). `sales`, an https URL, is where the upgrade screen sends people when a paid module gives no link of its own |
| `orgCustomization` | Lets org admins set an org logo and accent color. Off unless set |
| `backgrounds` (`light`, `dark`, `sidebarLight`, `sidebarDark`) | What module and org accents are checked against, when the brand's theme changes these backgrounds |

`defineBrand` throws when `name` is empty, when `email.color` or a `backgrounds` value isn't `#rrggbb`, when a link
isn't an `https:` URL or a path starting with `/`, or when `sales` isn't an `https:` URL.

```ts
// brand.ts
import { defineBrand } from "@avrik-ai/core-platform/ui";

export const brand = defineBrand({
  name: "Example Console",
  tagline: "The core-platform reference console",
  logo: { light: "/brand/logo.svg", dark: "/brand/logo-dark.svg", mark: "/brand/mark.svg" },
  favicon: "/brand/mark.svg",
  fonts: { sans: "Geist", mono: "Geist Mono" },
  email: { fromName: "Example Console", footer: "The core-platform reference console" },
  links: { docs: "https://example.com/docs", support: "https://example.com/support" },
  orgCustomization: true,
});
```

### Theme and fonts

Colors stay in the product's theme CSS, such as a [tweakcn](https://tweakcn.com) export, imported after the package
stylesheet, as in the [README's brand setup](../README.md#brand-setup) and [theme-tokens.md](theme-tokens.md).
`cp.RootLayout` marks `<html>` with `data-brand`, the brand's name in lowercase with dashes, so a theme can be scoped
to one brand.

`next/font` calls must be static in the app's own code, so the platform can't load fonts for you. Load them in
`app/layout.tsx`, pass their classes to `cp.RootLayout` as `className`, and set the variables in your CSS:

```tsx
// app/layout.tsx
import type { ReactNode } from "react";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { cp } from "../console";
import "./globals.css";

export const generateMetadata = cp.metadata;
export const viewport = cp.viewport;

const fonts = `${GeistSans.variable} ${GeistMono.variable}`;
export default function RootLayout({ children }: { children: ReactNode }) {
  return cp.RootLayout({ children, className: fonts });
}
```

```css
/* app/globals.css */
@import "tailwindcss";
@import "@avrik-ai/core-platform/ui/styles.css";
@import "../brand/theme.css";

body {
  --font-sans: var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif;
  --font-mono: var(--font-geist-mono), ui-monospace, SFMono-Regular, Menlo, monospace;
}
```

`core-platform brand check` checks a theme file's tokens and contrast. With a JSON copy of what `defineBrand` takes, it
also reports a missing favicon or logo file, fonts the CSS doesn't set as `--font-sans` or `--font-mono`, links that
don't parse, and an `email.color` below 4.5:1 with white text:

```bash
pnpm core-platform brand check theme.css --config brand.json --public public
```

### Module accents

In a host console with several products' modules, the modules carry no brand, only `icon` and `accent`, so the host's
brand applies. A module's accent colors only its nav entry. It must reach 3:1 against the sidebar background in both
modes: the platform's sidebar tokens, or the brand's `backgrounds.sidebarLight` and `sidebarDark`. Otherwise the entry
uses the console's sidebar accent, and `createConsole` logs a warning that names the module.

### Org customization

With `orgCustomization: true`:

- **Admin › General** shows an accent color field. The org logo field is always there, and with customization on, the
  logo shows in the sidebar.
- **The accent** is saved as `accentColor` through `PATCH /org/settings` (`updateOrgSettings`), and stored in
  lowercase. Saving refuses it with `invalid` unless text on it reaches 4.5:1 with white or near-black, whichever reads
  better, and it reaches 3:1 against the brand's `backgrounds.light`, or white.
- **Light mode only**: a saturated color rarely reaches 3:1 against both a light and a dark background (`#1d4ed8` gets
  2.7:1 on near-black), so checking both would refuse almost every useful color. Dark mode keeps the product's own
  accent, which already meets WCAG AA.
- **Applying it**: the shell writes one inline `<style>` for the org, which sets `--primary`, `--primary-foreground`,
  `--sidebar-primary`, `--sidebar-primary-foreground` and `--ring` outside dark mode.
- **Where**: the org's shell pages, and the org's invitation and deletion emails. Sign-in pages belong to no org yet,
  and account emails stay in the product's brand.

Without it, the field isn't shown, and saving an `accentColor` fails with `invalid`.

## 6. Startup and examples

### The startup hook

`cp.start()`, called from `instrumentation.ts`, records the console's modules and their versions in the module
registry. It never removes another console's modules and never replaces a newer version, so several consoles can share
one database. It then:

- logs a module that's older than the registry's record, and orgs and Apps whose slugs are reserved;
- logs whether the installation is single-org or multi-org, and records the mode for the operator CLI;
- refuses to start a single-org installation that has more than one org.

This records declarations. It isn't a migration or a seed: those are one-off tasks and never run at startup
([database.md](database.md)). If the database is down, it logs and returns, and the first authorization retries.

### The examples

None of these are published in the npm package.

| Folder | What it is |
| --- | --- |
| [`examples/console`](../examples/console) | The reference console, with the `notes`, `reports` and `status` modules |
| [`examples/standalone`](../examples/standalone) | A console with `notes` alone. The same Notes end-to-end tests run against both, which shows a module works unchanged on its own and in a host |
| [`examples/modules/notes`](../examples/modules/notes) | The full module: two nav items, list, detail, new and notebooks pages, a dashboard, a settings tab, an Admin item, server actions and its own `notes` schema |
| [`examples/modules/reports`](../examples/modules/reports) | A small paid module (`license: { required: true }`), with upgrade text, for the entitlement gate |
| [`examples/modules/status`](../examples/modules/status) | A tiny third module |
| [`examples/product`](../examples/product) | The starter a product repository copies ([products.md](products.md)) |

### Running the reference console

`docker compose up` in the repository runs it on <http://localhost:3000>, migrated and seeded, as a single-org
installation. Sign in as `admin@example.com` with the development password `core-platform-dev`. The playground runs
beside it on <http://localhost:3001>.

To work on it directly, set `DATABASE_URL` and `CORE_PLATFORM_ALLOW_SEED=true`, then:

```bash
pnpm core-platform migrate
pnpm example:migrate      # the notes schema
pnpm core-platform seed
pnpm example:seed
pnpm console              # http://localhost:3200
```

The example seed, like the platform's, runs only with `CORE_PLATFORM_ALLOW_SEED=true` and never in production. It sets
the development password, gives the admin each example module's Owner role, adds the Apps `sales` and `marketing`
beside `demo-app` with `notes` and `status` on, and adds fixture people and sample notes. It turns `reports` on in
`sales` and then removes its entitlement, so Reports shows its upgrade screen there. In a multi-org installation it
also adds the orgs `other` and `acme`, with a Reports billing grant of 5 seats for `acme`, so License and modules has a
subscription to show. Running it again changes nothing.

| Variable | Effect |
| --- | --- |
| `CORE_PLATFORM_BASE_URL` | The console's address. Defaults to `http://localhost:3200` outside production |
| `CORE_PLATFORM_ORG_MODE=multi` | Runs a multi-org installation. The default is single-org |
| `ALLOW_ORG_CREATION=1` | Lets signed-in people create orgs, in a multi-org installation |
| `CORE_PLATFORM_SELF_SIGN_UP=true` | Lets people sign up on their own |
| `CORE_PLATFORM_TRUSTED_ORIGINS` | Extra trusted origins, separated by commas |
| `CORE_PLATFORM_IP_HEADERS` | The header the proxy in front sets with the client's address, such as `x-real-ip`, for per-source sign-in limits. Set this or the next one in production ([auth.md](auth.md), section 2) |
| `CORE_PLATFORM_TRUSTED_PROXIES` | The proxies whose `X-Forwarded-For` entries to trust, as addresses or CIDR ranges separated by commas |
| `CORE_PLATFORM_MAIL_FILE` | Also appends each email as one JSON line to this file |
| `CORE_PLATFORM_ALLOW_CONSOLE_MAILER=1` | Lets a production build log emails with `consoleMailer()`, for tests and local demos. The reference console and its published image have no other mailer, so they can't send sign-in, reset or invitation emails: they're for trying the platform out. A product's own console passes a real mailer, such as `sesMailer()` |
| `CORE_PLATFORM_ALLOW_SIMULATED_CLOUD=1` | Lets a production build connect cloud accounts with the simulated provider, which never calls AWS |
| `CONSOLE_BRAND=second` | Runs the console in a second brand, for the brand tests |
| `CONSOLE_E2E=1` | Adds the test-only `testing` module, with a page that fails and one that loads slowly |

Outside production, `DATABASE_URL`, `CORE_PLATFORM_BASE_URL` and `CORE_PLATFORM_AUTH_SECRET` have development defaults
(`examples/console/settings.ts`). A production server refuses to start without them.

### Tests

| Command | What it runs |
| --- | --- |
| `pnpm test tests/unit/console` | The `defineModule` and `createConsole` checks, the pattern matcher, the route table, the proxy, breadcrumbs, nav grouping and brand emails |
| `pnpm test:db tests/db/console` | Request resolution, reserved names, the startup hook, the org accent, single-org installations, the org a request names, and the Admin menu |
| `pnpm test:console-e2e` | Playwright against a production build of the reference console on port 3200, with its own database on `DATABASE_URL`'s server. `CONSOLE=standalone` runs the standalone console, `CORE_PLATFORM_ORG_MODE=single` runs the single-org tests, and `CONSOLE_E2E_DEV=1` uses `next dev` |
