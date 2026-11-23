# @avrik-ai/core-platform

## 0.1.0-next.1

### Patch Changes

- be52ec7: The API description (`openapi.json`) now carries the package's version instead of `0.0.0`.

## 0.1.0-next.0

### Minor Changes

- 2613a54: Add authentication to `@avrik-ai/core-platform/server` and its screens to `@avrik-ai/core-platform/platform`.
  
  - `createCorePlatformAuth()` signs people in with an email and password, Google, GitHub or Microsoft, or their
    organization's SAML or OIDC single sign-on. Mount `auth.handler` at `/api/auth` and `auth.apiHandler` at
    `/api/core-platform/v1`.
  - `requireSession()`, `authenticateRequest()` and `unauthenticated()` check who is calling on every request. Sessions
    end after 8 idle hours or 24 hours, and removing a person, membership or org ends access on the next request.
  - People can belong to several orgs and switch between them (`switchOrg()`), without the organization plugin.
  - Service account keys, personal API tokens, and 15-minute EdDSA tokens with a published key set, for services, CLIs,
    agents and MCP servers. The new Go module `github.com/avrik-ai/core-platform/go` verifies the tokens.
  - SCIM 2.0 provisioning maps an identity provider's users and groups to members and teams.
  - `core-platform sso`, `core-platform scim` and `core-platform auth token` let installation operators configure SSO,
    SCIM and personal tokens until the admin screens arrive with authorization.
  - Seven screens: `SignInScreen`, `SignUpScreen`, `VerifyEmailScreen`, `ForgotPasswordScreen`, `ResetPasswordScreen`,
    `ChooseOrgScreen` and `NoOrgScreen`. The package stylesheet now also scans `./platform`.
  - `better-auth`, `@better-auth/sso` and `@better-auth/scim` are optional peer dependencies, needed only for `./server`.
  - `./db` adds the authentication, SSO and SCIM tables, `users.email_verified` and `users.image`,
    `org_members.last_sso_at` and `last_used_at`, and personal tokens in `api_keys`. `AUDIT_KINDS` gains
    `authentication`. All of these are additive migrations.
  - `docs/auth.md` covers setup, SSO and SCIM with the CLI, and verifying tokens in Go and Python.
- 2613a54: Add authorization to `@avrik-ai/core-platform/server` and its screens to `@avrik-ai/core-platform/platform`.
  
  - `createCorePlatformAuthz(auth, { modules })` decides who can see and do what with Cedar, on the server only.
    `requireAccess()`, `getAccess()` and `authorizeRequest()` protect pages, server actions and route handlers, and a
    denial is the same not-found answer as a missing resource. `access.filter()`, `appsAllowing()` and
    `paginateAuthorized()` check list pages in one batch, and `access.capabilities()` feeds `AccessProvider`, `useAccess`,
    `Can` and `Gate` in client components, which only ever see yes-or-no decisions.
  - Modules declare actions and resource types with `defineModuleAuthorization()`, and get Owner, Admin, Editor and
    Viewer roles. The platform adds its `platform:*` actions and the Org Owner, Org Admin, Security Admin, User Admin,
    Cloud Admin, Auditor and App Admin roles. `authz.syncBuiltIns()` writes them, as a deploy step after migrating.
  - Custom roles are made of permission sets: Allow and Deny rules with scopes and attribute, tag and creator
    conditions. Guardrails deny across the org or chosen Apps, with exemptions only an Org Owner can grant. Deny always
    wins, admins can only grant what they hold, and no change can lock an org out. Every save is versioned, with
    rollback.
  - Every decision is audited with the rules that decided it: one record per check, and one per batch or capability
    map. A decision whose record can't be written is a deny.
  - Server functions for the screens and the directory: `listRoles`, `getRole`, `createRole`, `copyRole`, `updateRole`,
    `removeRole`, `listAssignments`, `assignRole`, `unassignRole`, `listPermissionSets`, `getPermissionSet`,
    `previewPermissionSet`, `savePermissionSet`, `rollbackPermissionSet`, `removePermissionSet`, `simulate` and
    `effectivePermissions`. `authorizationMatrix()` lists the cases each module's tests must cover.
  - Four screens: `RolesScreen`, `PermissionSetsScreen` (the visual permission builder, with a plain-language summary
    and impact before saving), `PolicySimulatorScreen` and `EffectivePermissionsScreen`. None of them shows Cedar.
  - `createCorePlatformAuthz` adds routes under `auth.apiHandler`, so mount that handler from the module that creates
    the authz object: `export const { GET, POST, PUT, PATCH, DELETE } = authz.auth.apiHandler`.
  - `@cedar-policy/cedar-wasm` is an optional peer dependency, at exactly 4.14.0, needed only for authorization. Add it
    to `serverExternalPackages` in `next.config`. Products that only use authentication don't need it.
  - `core-platform authz` assigns and lists roles as the installation, prints generated Cedar, and manages backend
    credentials. `core-platform seed` makes the seeded admin Org Owner of the demo org.
  - Backends: the Go module adds the `authz` package, which decides locally from per-org bundles fetched with a backend
    credential and spools every decision durably before posting it, and moves to Go 1.26. `docs/examples/authorize.py`
    does the same in Python with cedarpy.
  - `./db` adds `permission_set_versions`, `role_permission_sets`, `authz_versions` and `backend_credentials`, and new
    columns on `roles` and `policies`. `ROLE_SCOPES` gains `app_only`, the scope of roles such as App Admin that can only
    be assigned for one App; code that switches over every scope needs a case for it. All migrations are additive.
  - `docs/authz.md` covers setup, the builder, the CLI and backends.
- 2613a54: The package is published as `@avrik-ai/core-platform`, under Avrik's npm scope, instead of `@avrik/core-platform`.
  Imports change from `@avrik/core-platform/...` to `@avrik-ai/core-platform/...`.
- 2613a54: core-platform is now under the Business Source License 1.1 instead of Apache-2.0. Non-production use stays free for
  everyone, and production use is free for organizations under US$1M in annual revenue and under US$1M in funding;
  larger organizations need a commercial license for production use. Each version becomes Apache-2.0 four years after
  it's published. LICENSING.md explains the terms.
- 2613a54: Add cloud accounts to `@avrik-ai/core-platform/server` and their screens to `@avrik-ai/core-platform/platform`.
  
  - **Setting up**: `createCorePlatformCloud(directory, { providers })` registers the `/cloud` routes on
    `auth.apiHandler`; create it in the same module as the authz and directory objects.
    - **Providers**: `awsProvider({ principalArn, templates? })` reaches customers' accounts with the installation's
      own AWS identity. `simulatedAwsProvider()` covers development and tests, and refuses production builds unless
      `CORE_PLATFORM_ALLOW_SIMULATED_CLOUD=1`.
    - **Optional peers**: `@aws-sdk/client-sts`, `-iam` and `-s3`, loaded on first use.
  - **Connecting**: each connection gets its own external ID and a generated CloudFormation template creating one role.
    - The admin pastes the role ARN. The platform assumes the role, confirms the account and checks the role's
      permissions with IAM's policy simulator.
    - One-click quick-create links need `templates`, an S3 location.
    - No credential is stored.
  - **Checking**: tests (at most 10 a minute), product uses, and `checkCloudAccounts(cloud)`, which products run daily
    from their scheduler, keep each account's status. Cloud admins get one email when an account fails and one when it
    recovers.
  - **Using accounts**:
    - `cloudAccess(access, { accountId, action })` returns 15-minute AWS credentials (at most 1 hour) for a module action
      on an account available in the current App.
    - Allowed regions are enforced with a session policy, and `SourceIdentity` names the caller.
    - `usableCloudAccounts()` and `CloudAccountSelect` list accounts for pickers.
    - Every request is one audit record.
    - `go/cloudaccess` and `docs/examples/cloud_access.py` do the same from Go and Python backends.
  - **Modules**: a module declares its own cloud account resource type and names it in `AppModule.cloud`, with the AWS
    permissions its role must grant.
  - **Permissions**: managing cloud accounts needs `platform:cloudaccount:manage` for the whole org. The built-in App
    Admin role gains `platform:cloudaccount:read` for its Apps.
  - **Screens**: `CloudAccountsScreen` (list, connect, details, test, edit, disconnect, reconnect), `CloudSetupScreen`
    and `CloudAccountSelect`.
  - **Database**: `./db` adds `cloud_connections`, `cloud_account_apps` and `cloud_account_checks`, and new columns on
    `cloud_accounts` and `orgs`. All migrations are additive.
    - **Deprecation**: `cloud_accounts.app_id` is deprecated. Feature 006 writes NULL and reads `scope` and
      `cloud_account_apps`; the migration copied existing values there.
  - **Docs**: `docs/cloud.md` covers setup, modules, scheduled checks and products' use.
- 2613a54: Add the module system and the console shell. Any product becomes a console by giving its brand, a
  landing page and one or more modules.
  
  - `defineModule()` in `./platform` declares a module's navigation, pages, dashboard, Admin pages and App settings tab
    on top of the platform's authorization and Apps. `createConsole()` and `consoleAccess()` in
    `./server` wire authentication, authorization and the directory for the product, and give it a root layout, the
    shell layout, the page, not-found, metadata, the API handlers, the proxy and a startup hook. A product's files are
    `console.ts` and a handful of one-line route files (`docs/console.md`).
  - Every console address is `/{org}/{app}/{module}/...`. Each page is checked three ways before it loads: the org's
    entitlement, the App's enabled modules, and the person's permission. A denial is not found; a paid module that's on
    but not entitled shows "not included".
  - The shell, after the upstream template: `ConsoleSidebar` with the org and App switchers, the modules' navigation, and
    the Settings and Admin menus from the design doc's Navigation table, hiding what the person can't use;
    `ConsoleHeader`, `Breadcrumbs`, `CommandPalette` (⌘K or ⌘J), `ThemeToggle`, `HomeTabs`, `SwitchingOrg`,
    `ModuleNotIncludedScreen`, `ConsoleError` and `ConsoleContextProvider`. `AccessProvider` takes the modules' states,
    and `Gate` says why a module's control is off.
  - The Org tenant and Single sign-on and SCIM screens, with their server functions and routes under
    `/api/core-platform/v1/org`: domains and their verification, SSO connections with a connection test, requiring SSO
    for a domain, and SCIM tokens. Each change and its audit record are written in one transaction, and changes that
    would lock people out are refused with `lockout`.
  - `defineBrand()` gains `tagline`, `favicon`, `fonts`, `email` (sender name, footer and button color), `links` (docs,
    support, terms and privacy), `orgCustomization` and `backgrounds`. The brand reaches every platform screen, the
    sign-in pages and the emails. With `orgCustomization`, the shell shows the org's logo, and org admins can
    set an accent color, which must contrast with the light theme (`OrgSettingsScreen` gains a `customization` prop).
  - `ModuleAuthorization.license` marks a paid module. The authorization bundle gains optional `paidModules` and
    `entitlements` (format 1, additive), and the Go module applies them with the same rule.
  - Every session route answers `409 { code: "org-changed" }` when the `x-core-platform-org` header names another org
    than the session's, so a tab left open in one org can't act on another.
  - `./db` adds `orgs.accent_color` with its check, and a trigger that rebuilds the authorization bundle when
    entitlements change. Both are additive.
  - `createConsole()` takes the cloud accounts as `cloud`, and then serves Admin › Cloud Settings with
    `CloudAccountsScreen` and `CloudSetupScreen`. Without it the group is hidden. `createCorePlatformCloud()`'s
    `paths.accounts` may contain `{org}`, which status emails replace with the org's slug.
  - `docker compose up` now runs the reference console on port 3000, next to the playground on 3001.
  
  **Upgrading**: a paid module's actions (a module whose App module declares `license: { required: true }`) are now
  refused unless the org holds an unexpired entitlement for it. Add entitlements for the orgs that use paid modules
  before upgrading. Free modules are unaffected.
- 2613a54: Add orgs, users, teams and Apps to `@avrik-ai/core-platform/server` and their screens to `@avrik-ai/core-platform/platform`.
  
  - `createCorePlatformDirectory(authz, { modules, orgs })` registers the directory's routes on `auth.apiHandler`.
    Create it in the same module as the authz object, and mount `directory.auth.apiHandler`.
  - **Members**: invitations by email with roles, re-checked when they're accepted against what the inviter may grant
    then; single-use links valid for 7 days; suspend, reactivate, remove and leave. New members get no default roles. An
    invitation also lets the invited address sign up when self sign-up is off.
  - **Apps**: create with modules (the creator becomes App Admin), the General and Members tabs, App-level invitations,
    and people search for App Admins.
  - **Modules**: `defineAppModule()` declares a module's license need and its App settings tab with a Zod schema. A
    module's actions are now denied, as not found, in Apps where the module is off, in the console and in backends.
    **Upgrade step**: turn modules on in existing Apps with `core-platform apps enable-module --module <id> --all-orgs
    --all-apps`.
  - **Teams**: create, rename and delete teams, change their members, and give them roles. Identity-provider teams and
    members are read-only, except their roles.
  - **Orgs**: settings and logo, making another member Org Owner, scheduled deletion that any Org Owner can cancel for 30
    days, and creating orgs from the console when the installation allows it (`orgs.allowCreation`, off by default).
  - **Switching**: `OrgSwitcher`, `AppSwitcher`, `homeFor()`, `requireApp()` and `NoAccessScreen`. When the current org
    stops being reachable, the choose-org and no-org screens say why (`?notice=org-unavailable`).
  - **Settings**: Profile, Preferences, Account security, Personal API tokens (with rotation), My access and
    Organization.
  - Pictures and logos are stored by the platform and served through signed links that expire. `imageUrlFor()` turns a
    stored reference into a link.
  - `sesMailer()` sends email through Amazon SES; `@aws-sdk/client-sesv2` is an optional peer.
  - Screens: `MembersScreen`, `TeamsScreen`, `AppsScreen`, `AppSettingsScreen`, `OrgSettingsScreen`, `CreateOrgScreen`,
    `OrgDeletionScreen`, `InvitationScreen`, `NoAccessScreen` and the six Settings screens. `DataTable` gains an optional
    `hideSearch` prop.
  - `./db` adds `invitations` and `images`, and new columns on `orgs`, `users` and `org_members`. Role assignments are now
    unique per org, which fixes a person being unable to hold a built-in role, such as Org Owner, in two orgs. All
    migrations are additive.
  - Feature 004's bundle gains `appModules`, and `go/authz` and `docs/examples/authorize.py` apply the same rule.
  - CLI: `core-platform org create`, `org restore`, `org housekeeping` and `apps enable-module`.
  - `docs/directory.md` covers setup, the screens and the CLI.
- 2613a54: Editions and extension points. Consoles take `extensions` beside `modules`: build-time packages admitted
  only with a certificate signed by Avrik's keys, which can add sign-in providers, directory provisioning, permission
  rule kinds, Admin pages, dashboards and API routes. Sign-in requirements now live in core-platform, keep refusing
  password sign-in for their domains when no extension provides them, and an operator can list and lift them with
  `core-platform signin requirements`. Enterprise SSO, domain verification, SCIM provisioning and the attribute, tag
  and creator conditions leave core-platform before its first release; existing data is kept for the enterprise edition
  to adopt.
- 2613a54: `@avrik-ai/core-platform/server` exports the extension API ([docs/editions.md](../docs/editions.md)): `defineExtension`,
  `ExtensionDeclarationError`, `ProvisioningError`, `cedarString` for rule kinds that compile conditions, and the types
  of extensions, sign-in providers, rule kinds, Admin items and the provisioning API.
- 2613a54: Give extensions `services.auth.handler`, the console's Better Auth handler for requests under `/api/auth`, so an
  extension route can serve a plugin's endpoints at another address, hooks and rate limits included. It's null in
  one-off commands.
- 2613a54: Let an extension's sign-in provider set Better Auth's rate limits for its own paths with `rateLimits`, or turn them
  off with `false` where it limits requests itself. `defineExtension` refuses rules for the paths core-platform limits.
- 2613a54: Give extensions their services: `connect(services)` on `defineExtension`, with the database, authorization, sign-in
  requirements, provisioning, first sign-in memberships, audit records for declared actions, and secrets encrypted with a
  key derived from the auth secret; `extensionServices` builds the same for one-off commands. An extension Admin item's
  `unlicensed` may choose per org. `./server` now also exports `errorResponse`, `SignInRequirementError` and the route,
  auth and resource types extensions use.
  
  `./db` now also exports `corePlatformMigrationStatus`, so an extension's migrate command can refuse to run before
  core-platform's migrations.
  
  Extension routes now refuse a change made with a session cookie from another site (`forbidden_origin`), as platform
  routes do.
  
  `cp.licensing.grant` now accepts an extension's licensed feature, as license keys already did.
- 2613a54: Add `@avrik-ai/core-platform/extensions`: `defineExtension`, `extensionServices`, their errors and types, and the
  provisioning API's types, without the console. An extension's one-off commands, such as its migrate command, can bundle
  it on its own, with no React, Next.js or screens. `./server` still exports the same.
- 2613a54: Initial release of the design system: 63 components, theme tokens with light and dark modes, product branding, and data table, chart, KPI and date-range widgets.
- 2613a54: Add service accounts and API keys, the audit log screen and export, a described REST API with a typed client, and
  local releases.
  
  - **Service accounts and keys** (`./server`, `./platform`):
    - `createCorePlatformKeys(directory)` with `listServiceAccounts`, `createServiceAccount`, `updateServiceAccount`,
      `setServiceAccountStatus`, `removeServiceAccount`, `createKey`, `rotateKey`, `revokeKey` and `checkExpiringKeys`;
      routes under `/api/core-platform/v1/service-accounts`; `ServiceAccountsScreen`.
    - A service account belongs to the org or to one App, fixed at creation; an App's service account gets roles and
      keys only in that App.
    - Keys expire within a year, rotate with an overlap of none, 1 hour, 1 day or 7 days, can't carry more access than
      their creator holds, and are limited to 600 requests a minute (`RateLimitedError`). Short-lived tokens from keys
      carry the key's id (`cid`), so the console refuses them once the key is revoked.
  - **The audit log**: `createCorePlatformAudit(directory)` with `listAuditRecords`, `getAuditRecord`,
    `exportAuditRecords` (CSV, at most 1,000,000 records, every export audited) and `applyAuditRetention`; routes under
    `/api/core-platform/v1/audit`; `AuditLogScreen`; an "Audit log retention" field on `OrgSettingsScreen`
    (`auditRetentionDays`). Audit records older than a year can be removed only by retention.
  - **Permissions**: `platform:apikey:manage` and `platform:audit:read` can be granted per App, and the built-in App Admin
    role holds both. Admin items whose action is granted per App appear to App Admins, Cloud accounts included.
  - **`createConsole`** creates both (`cp.keys`, `cp.audit`) and serves Admin › Organization › Service accounts and API
    keys and Admin › Security › Audit log.
  - **The API**: every route is described in `src/api/openapi.json`, served at `/api/core-platform/v1/openapi.json`.
    The new entry point `@avrik-ai/core-platform/api` exports `createCorePlatformClient` and `exchangeToken`, typed from it.
  - **Uniform errors and paging** (made before the first publication): every error is `{ error, message, ...details }`;
    `{ code: "UNAUTHENTICATED" }` and similar bodies are gone, `org_changed` drops its `code`, and the token endpoint's
    429 uses `Retry-After`. Every list answers `{ items, next }`: `GET /authz/roles` and `/authz/permission-sets` no
    longer answer bare arrays, `GET /authz/assignments` takes `limit` (default 25), and `GET /cloud/accounts` and
    `CloudAccountList` rename `accounts` to `items`. Go's `cloudaccess` returns an `APIError`.
  - **Database**: `./db` adds `api_key_rate`, `api_key_refusals` and `installation_settings`, and new columns on
    `service_accounts`, `api_keys` and `orgs`. All migrations are additive. Service account keys created before this
    version keep their expiry, possibly none.
  - **CLI**: `core-platform keys …` and `core-platform audit list|export|retention …`.
  - **Packaging**: the image `ghcr.io/avrik-ai/core-platform` is the reference console's standalone server with the CLI,
    for linux/amd64 and linux/arm64. `examples/product` is the starting point for product repos, which run with one
    `docker compose up`.
- 2613a54: Add licensing and paid module enablement.
  
  - **License keys**: Ed25519-signed JWTs (`typ: avrik-license+jwt`), verified offline against Avrik's public keys,
    which the package carries. An Org Owner adds the org's key on Admin › General Settings › License and modules;
    operators install an installation-wide key with `core-platform license install`. Keys are verified again whenever
    the authorization snapshot is built, so a test-signed key never counts on a production build.
  - **`verifyLicense(key, { module, orgId?, installationId?, now?, testKeys? })`** in `./server`, and
    `licensing.Verify(token, licensing.Options{...})` in the new Go package `github.com/avrik-ai/core-platform/go/licensing`,
    let a paid module check its own license. They give the same answer for every case in the shared fixtures.
    `licenseKeysFor(access)` and Go's `Authorizer.LicenseKeys(ctx, orgID)` return the keys covering an org.
  - **Stages**: active, expiring (30 days before the end), grace (14 days by default), read-only (30 days by default:
    only reading actions) and locked, computed from the dates at decision time. No stage deletes or changes data, and
    renewing restores everything at once.
  - **Seats and App limits** on paid modules: Org Owners assign seats on License and modules, and turning a paid module
    on past its App limit is refused with `limit` (`code: "app-limit"`). Seats never refuse invitations, roles or team changes, and a
    seat goes with its holder's membership. Free modules and platform features are never limited.
  - **Billing grants**: `cp.licensing.grant()`, `revoke()` and `list()` for a billing system's own code, and
    `core-platform entitlements grant|revoke|list` for operators. Grants are repeatable upserts, independent of keys.
  - **Notices**: `cp.licensing.sendNotices()`, run daily, emails Org Owners 30, 7 and 1 day before the end and when grace,
    read-only and locked begin, once each, in the console's brand. Org Owners see notices in the shell.
  - **Screens**: `LicenseScreen`, `ModuleUnavailableScreen` (variants `upgrade`, `renew`, `no-seat` and `over-limit`;
    `ModuleNotIncludedScreen` stays as a deprecated alias), `ReadOnlyNotice` and `LicenseNotices`. `AccessProvider`'s
    module states gain `not-licensed`, `locked`, `read-only`, `no-seat` and `over-limit`; `not-entitled` is still
    accepted. Settings › Organization shows the plan and each paid module's stage.
  - **Declarations**: `defineModule({ upgrade: { text, href, label } })` for paid modules, and `defineBrand`'s
    `links.sales`. `createConsole({ licensing: { keys: false } })` for hosted installs that take licenses from billing.
  - **Authorization bundle** (format 1, additive): `actions[].level`, `licensing`, `licenseKeys` and
    `invalidLicenseKeys`. The gate in TypeScript, Go and Python adds the reasons `module-read-only`, `module-no-seat` and
    `module-over-limit`, and Go and Python now record the reason in decision records.
  - **`./db`**: the tables `installation`, `licenses`, `module_seats` and `license_notices`, the columns
    `entitlements.grace_days`, `entitlements.read_only_days` and `apps.modules_enabled_at`, and the check
    `entitlements_limits_shape`. Migration `0018_licensing` is additive.
  - Licensing refusals use the existing error codes, with `code` naming them: `limit` (429) with
    `code: "seat-limit"` or `"app-limit"`, and `managed` (409) with `code: "module-read-only"` or `"keys-disabled"`. A
    refused key is `invalid` with `reason`. No error code is added, so the API document stays additive.
  
  **Upgrade notes**:
  
  - Entitlements with an end date now get 14 days of grace and 30 days read-only before they lock, instead of being cut
    off at once. Set `grace_days` and `read_only_days` to 0 on a grant to keep the old behavior.
  - The bundle's `entitlements[module]` now holds the read-only start instead of the end date. It still means "refuse
    after this", so Go and Python services built before this release keep full use through grace and refuse from
    read-only on, which is stricter, never looser.
  - No production license key verifies until a maintainer adds Avrik's first public key from `platform-ops`; the
    release check `pnpm check:license-keys` refuses a non-prerelease version until then (docs/licensing.md).
- 2613a54: Modules record their own audit events.
  
  - Declare the events a module records with `events` in `defineModuleAuthorization`, namespaced like its actions
    (`insights:query:run`).
  - Record them in the console with `access.audit.record({ action, resource, details })`. Module pages, dashboards and
    Admin pages, and `consoleAccess({ module })`, bind it to the calling module. The call resolves once the event is
    written, and rejects with `EventRefusedError` or `AuditWriteError`.
  - Go backends record them with `(*authz.Authorizer).RecordEvent`, and Python backends with
    `Authorizer.record_event` and `record_event_async`. Events are spooled and delivered with decision records, to the
    new `POST /api/core-platform/v1/authz/events`.
  - Details are at most 16 KB. Field names that look like secrets, and values in a credential format, are refused.
  - The audit log has a new kind, `module_event`, shown as "Module event". Listings with no kind filter include it, so
    existing API clients will see this value. Records gain `module`, filters and the CLI gain `module`, and export gains
    a last column, `Module`.
  - The bundle gains `events`, and its ETag now changes when the console's declarations change. `AUDIT_KINDS` is
    unchanged; the new `AUDIT_RECORD_KINDS` lists all four kinds.
- 2613a54: Add the platform's data model and migrations to `@avrik-ai/core-platform/db`.
  
  - Fifteen tables in the Postgres schema `core_platform`: users, orgs, org memberships, teams, team memberships, Apps,
    entitlements, cloud accounts, roles, policies, service accounts, role assignments, API keys, the audit log and the
    module registry. Integrity rules are enforced by the database itself.
  - `migrateCorePlatform(db)` and `core-platform migrate`, with a lock against concurrent runs and a check that refuses
    to run against a database migrated by a newer version. `core-platform migrate status` reports pending migrations.
  - `core-platform seed`, for development only, adds a demo org, App and admin user.
  - `drizzle-orm` and `pg` are optional peer dependencies, needed only for `./db`.
  - `docs/database.md` covers product setup, deploy order, read-only access for backend services and AWS Lambda.
- 2613a54: Add the Python SDK, `avrik-core-platform` on PyPI, released with the same version as the npm package and the Go
  module ([docs/python.md](../docs/python.md)).
  
  - **Tokens**: `Verifier` checks the console's short-lived tokens offline, with a key cache that survives console
    outages and verifies rotated keys at once. `ServiceTokens` exchanges a service account key for a short-lived token.
  - **Authorization**: `Authorizer` decides locally from each org's bundle with the console's answers, including the
    checks the console makes before deciding and the paid module gates. It refreshes bundles in the background, never
    waits on a slow console while a bundle is under a minute old, and fails closed.
  - **Decision records**: every decision is written to a durable spool before the check returns and delivered to the
    audit log, with Go's file format, so Go and Python processes can share a folder. Records the console refuses are
    set aside; the spool's limit makes checks deny rather than go unaudited.
  - **Cloud access and licensing**: `CloudAccess` gets a connected account's short-lived credentials; `licensing.verify`
    checks a paid module's license keys offline.
  - **Integrations**: FastAPI dependencies and exception handlers (401 and 404 in the platform's error shape), gRPC
    interceptors for sync and async servers (`UNAUTHENTICATED` and `NOT_FOUND`), and OpenTelemetry metrics.
  - **Parity**: the SDK's tests run the shared token, authorization and license fixtures, and drive it against a
    console on real Postgres.
  - **CI and releases**: a `python` job in `pnpm ci:local` on Python 3.12 and 3.13; the preflight needs uv 0.13.0. The
    release builds every artifact before publishing any, publishes the Python package to PyPI with `UV_PUBLISH_TOKEN`,
    and its rehearsal installs it from a local index and runs a smoke check against the image's console.
  - **License allow-list**: moved to `scripts/license-allow-list.json`, shared by the npm and Python checks.
  - **Removed**: the copyable examples `docs/examples/authorize.py`, `verify_token.py` and `cloud_access.py`; the SDK
    replaces them.
- 2613a54: License an extension's rule kinds with its feature: without the license for changes, the permission builder keeps and
  removes their conditions but refuses adding or changing one, in saves and rollbacks, with `module-not-entitled` or
  `module-read-only`.
- 2613a54: Single-org and multi-org installations. `directory.orgs.mode` (or `CORE_PLATFORM_ORG_MODE`) chooses the mode, and
  single-org is the default. A single-org installation never shows its org: addresses carry no org, there's no org
  selector, chooser or create-org screen, and Admin reads as the installation's settings. Start refuses a single-org
  installation with more than one org and shows a setup page while it has none. The mode is recorded in the new
  `core_platform.installation` table, which the operator CLI reads; `core-platform status` reports it.
  
  In a multi-org installation the address alone chooses the org. A page renders the org in its address, and requests
  from it name their org with `x-core-platform-org`, which now selects the org instead of refusing with `org_changed`,
  so two tabs act in two orgs. `/` and sign-in land in the last-used org. `useConsoleFetch()` from `./platform` sends the
  header for extension and product screens.
  
  The console no longer has an org selector: its sidebar has no `OrgSwitcher`, its search lists no orgs, and it serves no
  `/choose-org` page or switch step. `OrgSwitcher` and `ChooseOrgScreen` remain for apps built without the console shell.
  Removed: `SwitchingOrg` and the `org_changed` error.
  
  Org-level changes are Org Admin and Org Owner only: Org Admin can now manage the license, and Security Admin no longer
  holds `platform:auth:manage`.

### Patch Changes

- 2613a54: The console header no longer makes React warn about a missing key for its command palette and actions.
- 2613a54: Public guides in `docs/`, with an architecture overview, a theme-token reference, a security policy and a code of
  conduct. The OpenAPI description names the console's real session cookie, `core-platform.session_token`, and its
  descriptions and the Go authorizer's error messages no longer cite internal notes.
- 2613a54: Fix the issues a pre-launch review found.
  
  - **Return paths**: a refused email or reset link's `callbackURL`, and every screen's return path, go only to this
    site. Paths a browser would take elsewhere, such as `/\t/evil.example`, are refused.
  - **Identity provider addresses**: an OIDC connection's discovery document, key set, token and user info endpoints
    must be public https addresses, unless their origin is in `trustedOrigins` (the CLI reads
    `CORE_PLATFORM_TRUSTED_ORIGINS`). Errors no longer echo what the address answered.
  - **Account lockout**: each sign-in attempt is counted before its password is checked, so parallel attempts can't get
    past 10 failures. A production console without `ipAddress` warns once at startup.
  - **Go authorizer**: with this version's bundle, which adds `actions[].appliesTo` and `resourceTypes`, it refuses an
    undeclared action or resource type, an App-scoped resource without its App, and an action on a type it doesn't
    apply to, as the console does.
  - **Modules in Apps**: turning modules on and off at once no longer loses one of the changes.
  - **Migrations**: each statement waits at most 10 seconds for a table lock (`ddlLockTimeoutMs`,
    `core-platform migrate --ddl-lock-timeout`), then the run fails and changes nothing. `pnpm check` refuses a new index
    on an existing table without a `-- locks:` reason. docs/database.md explains upgrading a large audit log.
  - **Connections**: `corePlatformPoolOptions()` and `watchPool()` in `./db` give a pool timeouts, and keep a dropped idle
    connection from ending the process. The reference console and the product starter use them.
  - **Scheduled work**: license notices and key expiry warnings left claimed by a run that stopped are sent by a run
    more than 30 minutes later. Migration 0019 adds `api_keys.expiry_warning_claimed_at`. Background cloud account checks
    run through Next's `after()`, so serverless runtimes finish them.
  - **List screens**: Apps, teams, App members and cloud accounts load every page, up to 1,000 rows, and say when they
    stop there.
- 2613a54: Fix six security issues a pre-launch review found.
  
  - **Granting counts the admin's own Deny rules.** An admin couldn't grant access a Deny rule takes from them, such as
    reading every project when they're denied production ones, or a particular App. Granting within what the Deny
    leaves, or a role with the same Deny, still works. A grant whose conditions need over 2,000 resources checked is
    refused.
  - **Key last use.** Using one key or personal token marked every other key in the installation as used, revoked ones
    included. Only the key used is updated now.
  - **SCIM manages only the org's verified domains.** It refuses to create, link or move an email outside them
    (`400`, `scimType: "invalidValue"`), and a SCIM token needs a verified domain first, so an org's identity provider
    can't own and later take over someone else's account.
  - **Go authorizer**:
    - A record the console refuses is moved to `<spool file>.rejected`, and the rest are sent, so one bad record no
      longer holds up the spool until every check denies. That file counts toward `SpoolMax`, so checks still deny if
      refusals persist.
    - Decisions whose record the console would refuse deny at once.
    - `Filter` writes one record per resource type.
    - Bundles refresh in the background, and records are sent without holding the spool's lock, so a slow console no
      longer slows checks.
  - **Production defaults.** The published image's console refuses to start without `DATABASE_URL`,
    `CORE_PLATFORM_BASE_URL` and `CORE_PLATFORM_AUTH_SECRET`, rather than using a secret written in this repository.
    `consoleMailer()` refuses to send in production unless `allowInProduction` or `CORE_PLATFORM_ALLOW_CONSOLE_MAILER=1`.
