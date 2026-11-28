# Orgs, users, teams and Apps

How a product console lets orgs run themselves: inviting people, teams, Apps and the modules in them, org settings,
switching between Apps, and each person's own Settings. This builds on [authentication](auth.md) and
[authorization](authz.md): every admin action is checked with the platform's `platform:*` actions, and a denial is not
found.

## 1. Setting up

A console built with `createConsole` ([console.md](console.md)) creates the directory for you, and takes its options
under `directory`. Without the console shell, create the directory in the same module as the authz object, so every
page that has `authz` has the directory too (Next.js builds each page and route separately):

```ts
// lib/authz.ts
import "server-only";
import { createCorePlatformAuthz, createCorePlatformDirectory, defineAppModule } from "@avrik-ai/core-platform/server";
import { z } from "zod";
import { auth } from "./auth";
import { notesAuthorization } from "./notes-module";

export const authz = createCorePlatformAuthz(auth, { modules: [notesAuthorization] });

const notesApp = defineAppModule({
  id: "notes",
  label: "Notes",
  description: "Notebooks and notes.",
  settings: {
    label: "Notes",
    schema: z.object({
      defaultNotebook: z.string().trim().min(1).max(100).describe("Default notebook"),
      retentionDays: z.number().int().min(1).max(3650).describe("Days to keep notes"),
    }),
    defaults: { defaultNotebook: "General", retentionDays: 365 },
  },
});

export const directory = createCorePlatformDirectory(authz, {
  modules: [notesApp],
  // Multi-org only. Hosted installations usually turn creation on; self-hosted ones usually leave it off.
  orgs: { mode: "multi", allowCreation: process.env.ALLOW_ORG_CREATION === "1" },
});
```

The repository's example module declares the same in
[`examples/modules/notes/app.ts`](../examples/modules/notes/app.ts). An App module's `id` must be a module declared to
`createCorePlatformAuthz`. Its `defaults` must pass its schema; `createCorePlatformDirectory` throws an
`AppModuleDeclarationError` otherwise. A settings tab is shown only to people who may manage the App, unless you set
`visibility: "readers"`, which shows it read-only to others.

Mount the versioned API from the directory object, as with authz:

```ts
// app/api/core-platform/v1/[...path]/route.ts
import { directory } from "@/lib/authz";
export const { GET, POST, PUT, PATCH, DELETE } = directory.auth.apiHandler;
```

Other options: `paths.invitation`, where you mount `InvitationScreen` (default `/invite`); `reservedSlugs` and
`orgCustomization`, which `createConsole` sets (section 4).

### Email

For production email, pass `sesMailer({ from: "Acme <no-reply@acme.example>" })` as the auth object's `mailer`. It
needs `@aws-sdk/client-sesv2` installed, and also takes `region`, your own `client` and an SES `configurationSet`.
`consoleMailer()` stays the development option: a production build refuses to send with it unless
`CORE_PLATFORM_ALLOW_CONSOLE_MAILER=1`, as for tests and local demos.

### Turning modules on in existing Apps

A module's actions apply in an App only while the module is on there. When you add a module to an installation that
already has Apps, turn it on in them once, after migrating:

```bash
core-platform apps enable-module --module notes --all-orgs --all-apps
```

`core-platform seed` turns every installed module on in the demo App.

## Single-org and multi-org installations

An installation runs **single-org** (the default) or **multi-org**, set by `directory.orgs.mode` or
`CORE_PLATFORM_ORG_MODE`. Orgs, their data and their authorization are the same in both; the mode decides what people
see and how the org of a page is chosen. Any other value throws an `InstallationModeError` when the directory is
created.

### Single-org

```ts
export const cp = createConsole({
  // …
  directory: { orgs: { mode: "single" } }, // the default; or CORE_PLATFORM_ORG_MODE=single
});
```

A single-org installation has exactly one org and never shows it:

- **Addresses** leave out the org: `/admin/…`, `/settings/…`, `/{app}/…`, and `/` is the org's home. An address that
  still names the org, such as a bookmark from when the installation was multi-org, goes to the same page without it.
  An App can't take a top-level address: an identity page's (`sign-in`, `invite`, …), `api`, `_next`, `orgs`,
  `settings`, `admin`, `deletion`, a product's `reservedPaths`, or the org's own slug.
- **No org UI**: no org selector, no org in search or breadcrumbs, no create-org page, and the sidebar shows the brand
  only. Admin's "Organization" group reads "Settings", Settings › Organization reads "About this installation", and
  deleting the org isn't offered (`POST /org/deletion` is not found).
- **Setting up**: until the org exists, every page, sign-in included, shows "Set up this installation" with the
  command an operator runs: `core-platform org create --name … --slug … --owner …` (section 8). The owner gets an
  invitation, or signs in if they have an account.
- **Joining**: invitations, single sign-on and directory provisioning join the one org as they would any org. Where
  `auth.selfSignUp` is on, someone who signs up and was never a member joins it the first time they open the console,
  with no roles, audited as `platform:signin:member-joined` with `via: "self-sign-up"`. They see "no access yet" until
  an admin grants access. Removed, departed and suspended members don't rejoin this way.
- **Creating orgs** is refused everywhere, even with `orgs.allowCreation`. Startup warns that it's ignored.
- **Licensing** is the installation's key, as for any org, with the org's own key and billing grants on top
  ([licensing.md](licensing.md)).

### Multi-org

```ts
directory: { orgs: { mode: "multi", allowCreation: process.env.ALLOW_ORG_CREATION === "1" } }
```

Each org's pages are at `/{org}/…`, and the address alone chooses the org:

- **No org selector**: the console has no org switcher, no org chooser and no org list in search. A person reaches
  another org they belong to by its address: a bookmark, a link in an invitation or a shared link.
- **The page's org**: a page renders the org in its address once the person may enter it (an active member, and the
  session meets the org's sign-in requirements; otherwise they're sent to its provider). An org they can't enter, or
  one that doesn't exist, is not found, the same for both.
- **Requests from the page** name its org with the `x-core-platform-org` header, which chooses the org they act in, so
  two tabs in two orgs each act in their own. Platform screens send it; product and extension screens use
  `useConsoleFetch()` from `@avrik-ai/core-platform/platform`. API keys, personal tokens and short-lived tokens act in
  their own org; one naming another org acts in none.
- **Landing**: `/` and signing in go to the last org the person used, if they can still enter it, else the most recent
  one they can, else "no org yet". The shell records the last-used org as pages for another org open.
- **Org slugs** can't take a console address (`sign-in`, `api`, `orgs`, …), whether created in the console or by the
  operator command.
- **Creating orgs**: the operator command always works. People can create orgs through `/orgs/new` and the API only
  with `orgs.allowCreation`.

### Changing the mode

The mode is a setting, so changing it is a restart with the other value. Startup (`cp.start()`) records the mode the
console runs in, which `core-platform org status` shows, and logs it.

- **Single-org to multi-org** keeps everything: orgs, members, Apps, roles, credentials and the audit log are the same,
  sessions and personal tokens keep working, and addresses gain the org (`/admin/…` becomes `/{org}/admin/…`).
- **Multi-org to single-org** needs exactly one org that isn't removed. With more, startup throws
  `InstallationModeError` ("This installation has N orgs; a single-org installation has one."). Remove the others with
  the operator commands first, or keep the installation multi-org.
- **Before the one org exists**, a single-org installation shows "Set up this installation" on every page, sign-in
  included, with the `org create` command to run.

## 2. Members and invitations

| | |
| --- | --- |
| Invite | Up to 50 addresses at once, each with optional roles for the whole org or chosen Apps. Inviting without a role warns first: the person joins with no access (there are no default roles) |
| Links | Single-use, valid for 7 days, only for the invited verified address, and through the required provider when the org has a sign-in requirement. Only a fingerprint of the link is stored, so a lost email means resending, which makes a new link |
| Roles | Limited exactly as direct assignments, and checked again when the invitation is accepted against what the inviter may grant then. Roles that can't be given any more are skipped and shown on the invitation |
| Limits | 1,000 pending invitations per org; 100 sent per person per hour |
| Sign-up | When self sign-up is off, the invitation link still lets the invited address create its account, with a password or through a social provider that verifies the address |
| From an App | People who manage an App's members, such as its App Admins, can invite new people with roles in their Apps only |
| Suspend | Access to the org ends on the next request; roles and teams are kept for reactivating |
| Remove | Access ends; the membership, team memberships, roles and personal tokens in the org go; the account and its history stay |
| Managed | Members and teams that directory provisioning manages (`managed_by`) can't be changed here, except their roles |

Suspending or removing someone needs `platform:user:manage`, and no more administrative access on their side than
the admin could grant: a User Admin can't suspend an Org Owner, Org Admin or Security Admin. Roles for a product's
modules don't count.

Nobody can remove or suspend the org's last Org Owner, including themselves.

## 3. Apps and modules

- Creating an App takes a name, an address and the modules to turn on, with every module the org is entitled to
  preselected. The creator becomes its App Admin.
- An App's settings page has General, Members, Modules, and one tab per enabled module with settings.
- The Members tab lists everyone with a role in the App or for the whole org. People who manage its members can add
  people, teams and service accounts with App roles, and invite new people by email.
- A module needs an entitlement only when it declares `license: { required: true }`. Turning a module off keeps its
  settings and data; its actions on the App's resources are not found until it's back on, in the console and in Go
  and Python backends (the authorization bundle's `appModules`).
- **App limits** ([licensing.md](licensing.md)): turning a paid module on in more Apps than its license allows is
  refused with `limit` (`code: "app-limit"`), in an App's Modules tab and in a new App's modules. A read-only paid
  module can't be turned on in more Apps (`managed`, `code: "module-read-only"`), and its settings can't be saved.
  Creating Apps and turning on free modules are never limited.
- Settings are validated with the module's Zod schema when saved, with a message on each invalid field. The generic
  form shows strings, numbers, booleans, enums and lists of strings, labeled from `.describe()`. For anything else,
  pass your own component in `AppSettingsScreen`'s `moduleTabs`; saving still goes through the server.

## 4. Org settings and deletion

- Name, address, logo, default time zone and language, and how long the audit log is kept ([audit.md](audit.md)). An
  address is unique among live orgs and orgs scheduled for deletion. Saving settings that someone else changed since
  you loaded them is refused with `stale`.
- **Reserved addresses**: a console serves its own pages beside orgs and Apps, so `createConsole` passes the option
  `reservedSlugs: { org, app }`. `createOrg`, `updateOrg`, `createApp` and `updateApp` then refuse those addresses
  with `invalid` and a message on `slug`. Org addresses can't be the console's identity paths (`sign-in`, `invite`,
  `orgs` and the rest), `api`, `_next` or the console's `reservedPaths`, and App addresses can't be `settings`,
  `admin` or `deletion` ([console.md](console.md)). Without the option, every valid address is accepted.
- **Accent color**: when the console's brand sets `orgCustomization`, the settings take `accentColor`, a `#rrggbb` or
  `null`. It's refused with `invalid` unless text on it reaches 4.5:1 and it reaches 3:1 against the light
  background, and it applies in light mode only. Without org customization, `accentColor` is refused. The org's
  invitation and deletion emails use its color.
- Deleting is scheduled: members lose access at once, every Org Owner gets an email, and any Org Owner can cancel for 30
  days. After that the deletion is final and only an operator can restore the org (section 8).
- Org Owners make another member Org Owner from the danger zone.

## 5. Switching and landing

The console shell places `AppSwitcher` in its sidebar. A console has no org selector: the address chooses the org.
`OrgSwitcher` and `ChooseOrgScreen` stay for apps built without the console shell. The App switcher records the App
you choose, and `homeFor(access)` returns where to land: the App used last, the first reachable App, the org itself
for org-wide roles only, or "no access yet" with up to five admins to ask (`NoAccessScreen`).

Use `requireApp(directory, { app })` on an App's landing page. `app` is the App's id or address. An App that's
removed, unknown or out of reach sends the person home with `?notice=app-unavailable`, the same for all three. Pages
inside a reachable App still answer not found on deny.

## 6. The person's own Settings

`ProfileScreen`, `PreferencesScreen`, `AccountSecurityScreen`, `PersonalTokensScreen`, `MyAccessScreen` and
`OrganizationScreen` need only a session: they act on the person's own records. Account security uses Better Auth's own
endpoints for passwords and sessions, and shows each session's browser, device and IP address. Personal tokens are
described in [auth.md](auth.md).

Pictures and logos are stored by the platform and shown through signed links that last an hour. Better Auth's session
holds a reference (`core-platform:image/<id>`), not a usable link: show pictures from the platform's responses, or turn
the reference into a link on the server with `imageUrlFor(directory, user.image)`.

## 7. Screens

All screens come from `@avrik-ai/core-platform/platform`.

| Screen | Page check | Capabilities to pass |
| --- | --- | --- |
| `MembersScreen` | `platform:user:read` | `platform:user:manage`, `platform:role:assign`, `platform:team:read` |
| `TeamsScreen` | `platform:team:read` | `platform:team:manage`, `platform:role:assign`, `platform:user:read` |
| `AppsScreen` | a session in the org | `platform:app:create` |
| `AppSettingsScreen` | `platform:app:read` on the App | `platform:app:manage`, `platform:member:manage`, `platform:role:assign` on the App |
| `OrgSettingsScreen` | `platform:settings:manage` | `platform:org:delete`, `platform:role:grant-any` |
| `CreateOrgScreen` | a session, when `orgCreationAllowed(directory)` | none |
| `OrgDeletionScreen`, `InvitationScreen`, `NoAccessScreen`, the six Settings screens | a session (the invitation screen needs none) | none |

## 8. Operator CLI

Each command takes `--database-url`, which defaults to `DATABASE_URL`.

```bash
core-platform org create --name Acme --slug acme --owner admin@acme.com [--base-url https://console.acme.com]
core-platform org restore --slug acme       # or --id <id>
core-platform org housekeeping              # records finalized deletions and expired invitations; safe to run daily
core-platform org status                    # the installation's mode and how many orgs it has
core-platform apps enable-module --module notes --org acme --all-apps
```

`org create` works whatever the console allows people to do, with two limits. It refuses a console address as the
slug, and in a single-org installation it refuses a second org (exit code 2). It reads the mode a console last
started in; before any console has started on the database, it allows only the first org. For an owner address with
no account, it prints an Org Owner invitation link, complete when you pass `--base-url`.

`org restore` brings back a removed org, unless another org now uses its address.

`apps enable-module` takes `--org <slug>` or `--all-orgs`, and `--app <slug>` or `--all-apps`. It applies a paid
module's App limit, from the org's license and grants ([licensing.md](licensing.md)). Apps past the limit are
skipped, and it exits with code 6 (refused) and names how many. The CLI has no module definitions, so the
authorization check stays the backstop for paid modules without a limit.

## 9. Tests

| Command | What it runs |
| --- | --- |
| `pnpm test tests/unit/directory` | Image checks, the SES mailer and the settings form's fields |
| `pnpm test:db tests/db/directory` | Every function's checks and refusals against real Postgres, the route sweep and the CLI |
| `pnpm test:perf` | The members list at 10,000 members and 1,000 teams |
| `pnpm test:auth-e2e` | Every screen in the test app, with accessibility checks in light and dark mode |
