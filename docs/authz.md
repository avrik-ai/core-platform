# Authorization

How a product console decides who can see and do what, with `@avrik-ai/core-platform/server` and
`@avrik-ai/core-platform/platform`, and how Go and Python backends make the same decisions. Authentication, which
establishes who is calling, is in [auth.md](auth.md).

Every check runs on the server with [Cedar](https://www.cedarpolicy.com/). A denial returns not found, the same as a
resource that doesn't exist, and every decision is written to the audit log with the rules that decided it. The browser
only ever receives yes-or-no decisions.

## 1. Setting up

Install the engine, at exactly this version (4.14.1 was published without its `.wasm` file):

```bash
pnpm add @cedar-policy/cedar-wasm@4.14.0
```

Next.js must load it unbundled, because it reads its `.wasm` file from beside its own code:

```ts
// next.config.ts
export default {
  transpilePackages: ["@avrik-ai/core-platform"],
  serverExternalPackages: ["@cedar-policy/cedar-wasm"],
};
```

Declare each module's resource types and actions. This is the example Notes module, slightly shortened
([examples/modules/notes/authorization.ts](../examples/modules/notes/authorization.ts)):

```ts
// modules/notes/authorization.ts
import { defineModuleAuthorization } from "@avrik-ai/core-platform/server";

export const notesAuthorization = defineModuleAuthorization({
  id: "notes",
  version: "1.0.0",
  label: "Notes",
  resourceTypes: {
    Notebook: { label: "Notebook", description: "A group of notes in an App." },
    Note: {
      label: "Note",
      description: "A note in a notebook.",
      attributes: {
        visibility: {
          label: "Visibility",
          values: [{ value: "private", label: "Private" }, { value: "shared", label: "Shared" }],
        },
      },
    },
  },
  actions: {
    "notes:note:read": { label: "View notes", description: "Open and list notes.", resourceType: "Note", level: "read" },
    "notes:note:update": { label: "Edit notes", description: "Change notes.", resourceType: "Note", level: "write" },
    "notes:note:delete": { label: "Delete notes", description: "Remove notes.", resourceType: "Note", level: "admin" },
  },
});
```

- **Names**: actions are `<module>:<type>:<verb>`, and resource types are PascalCase. In checks, a resource type is
  `<module>::<Type>`, such as `notes::Note`.
- **Levels**: each action's `level` is `read`, `write`, `admin` or `owner`. Every module gets Owner, Admin, Editor and
  Viewer roles from them.
- **Groups**: `groups` names sets of actions. Rules on a group, including the automatic `notes:note:*` and `notes:*`,
  cover actions the module adds later.
- **Scope**: a resource type lives in an App by default. `scope: "org-or-app"` lets it live at the org too.
- **Extra built-in roles**: `builtInRoles` adds roles beyond the four by level.
- **The simulator**: an optional `describeResource` returns a real resource's location and attributes, so the policy
  simulator can test it.

A console made with `createConsole` builds the authorization object for you from its modules, as `cp.authz`
([console.md](console.md)). Without a console, create it next to the auth object:

```ts
// lib/authz.ts
import "server-only";
import { createCorePlatformAuthz } from "@avrik-ai/core-platform/server";
import { auth } from "./auth";
import { notesAuthorization } from "./notes-authorization";

export const authz = createCorePlatformAuthz(auth, { modules: [notesAuthorization] });
```

Then mount the versioned API **from the authz object**, so the authorization routes it adds are part of that route's
bundle (Next.js builds each route separately):

```ts
// app/api/core-platform/v1/[...path]/route.ts
import { authz } from "@/lib/authz";
export const { GET, POST, PUT, PATCH, DELETE } = authz.auth.apiHandler;
```

### Deploying

Run the built-in sync after migrating, as a deploy step. It writes the built-in roles for the console's modules, is
idempotent, and writes nothing when nothing changed. If you skip it, the first check in each process runs it.

```ts
await migrateCorePlatform(db);      // or: core-platform migrate
await authz.syncBuiltIns();         // cp.authz.syncBuiltIns() in a console
```

A console never removes another console's modules, and an older module version never overwrites a newer one, so
several consoles can share one database.

## 2. Protecting pages, actions and APIs

```ts
// A page: signs in if needed, then checks. Denied, another org's, or missing: notFound().
const access = await requireAccess(authz, { action: "notes:note:read", resource, appId: params.app });

// More checks in the same request.
await access.authorize("notes:note:update", resource); // notFound() on deny
if (await access.check("notes:note:delete", resource)) { /* ... */ }

// A route handler: 401 for no credential, 404 for a denial, or { access }.
const result = await authorizeRequest(authz, request, "notes:note:delete", async () => findNote(id), { appId });
if (result instanceof Response) return result;
const { access } = result;
```

A resource is `{ type: "notes::Note", id, appId, attributes, tags, createdBy }`. For platform actions it's
`{ type: "platform::App", id }` or `{ type: "platform::Org" }`. Pass `appId` for the App the request is in, such as
the one in the URL: a resource in any other App is then not found.

In a console, a module's server actions and route handlers get the request's access from `consoleAccess`
([console.md](console.md)).

### Lists

Scope the query by App first, then check the page in one batch, which writes one audit record:

```ts
const apps = await access.appsAllowing("notes:note:read"); // "all" or App ids, for WHERE app_id IN (...)
const page = await paginateAuthorized({
  access, action: "notes:note:read", pageSize: 25, cursor,
  fetch: (cursor, limit) => listNotes({ apps, cursor, limit }),
  toResource: (note) => ({ type: "notes::Note", id: note.id, appId: note.appId }),
});
```

`paginateAuthorized` keeps fetching until the page is full, and returns only `next`, never a total, so hidden items
can't be counted. A page holds at most 100 items.

### Controls in client components

Compute the decisions on the server and pass them down. Hiding a control is a convenience, never the check:

```tsx
const capabilities = await access.capabilities(["notes:note:update", "notes:note:delete"], resource);
return (
  <AccessProvider capabilities={capabilities}>
    <Can action="notes:note:update"><EditButton /></Can>
    <Gate action="notes:note:delete" reason="Only admins can delete"><DeleteButton /></Gate>
  </AccessProvider>
);
```

`Can` hides its children unless the action is allowed. `Gate` disables its child and explains why in a tooltip.

### Failures

Errors in the engine or the data, an unknown action, and an audit record that can't be written all deny. In
development an unknown action or resource type also throws, so mistakes show up early.

### Recording module events

Besides the decisions the platform records for it, a module records its own events in the audit log, such as "this
note was exported" or "this query ran". Declare them with the module's authorization, named like its actions:

```ts
export const notesAuthorization = defineModuleAuthorization({
  id: "notes",
  // … resourceTypes, actions …
  events: {
    "notes:note:export": { label: "Note exported", description: "A note's text was downloaded.", resourceType: "Note" },
  },
});
```

An event's name can't repeat an action, a group or another event, and its `resourceType` names the module's own types;
the console refuses to start otherwise. An event without a `resourceType` is about no resource. A label has 1 to 100
characters and a description 1 to 500. Events aren't permissions: they never appear in roles or the rule builder.

Record one with `access.audit.record` in TypeScript, `RecordEvent` in Go and `record_event` in Python
([section 5](#5-backend-services)):

```ts
const access = await consoleAccess({ appId, module: "notes" });
await access.audit.record({
  action: "notes:note:export",
  resource: { type: "notes::Note", id: note.id, appId: note.appId },
  details: { length: note.body.length },
});
```

The event is written before the call returns. The actor, org, App, module and time come from the request, never from
the arguments. Reading events is in [audit.md](audit.md), "Module events".

Recording is refused with `EventRefusedError`, whose `reason` says why, when:

- the action isn't a declared event, or it's another module's and the access is bound to a module;
- the resource isn't one of the event's types, an App-scoped resource has no App, or it's in another App than the
  request's;
- the module is off in the App (a closed paid-module gate doesn't stop recording);
- the details aren't a JSON object, are over 16 KB, are nested more than 5 levels deep, have a field named like a
  secret (`password`, `apiKey`, `tokenHash`…), or hold a credential (an `acp_`, `acb_` or `scim_` key, a signed token or
  a private key block).

The reasons are the same strings in TypeScript, Go and Python, held to
[go/authz/testdata/events.json](../go/authz/testdata/events.json). A recording that can't be written fails with
`AuditWriteError`, so the module can refuse the work rather than do it unrecorded. Record the event before you hand
over what it describes.

## 3. Roles, permissions and guardrails

| Built-in role | Scope | What it allows |
| --- | --- | --- |
| Org Owner | Whole org | Everything, including removing the org, guardrail exemptions and granting anything |
| Org Admin | Whole org | Everything else, the org-level changes and the license included |
| Security Admin | Whole org | Roles, permissions, policies, the audit log |
| User Admin | Whole org | Users, teams and their role assignments |
| Cloud Admin | Whole org | Cloud accounts |
| Auditor | Whole org | Read-only access to users, teams, Apps, roles, permissions, cloud accounts and the audit log |
| App Admin | One App | That App's settings, members and role assignments, its cloud accounts (read-only), its service accounts and keys, and its audit records |
| `<Module>` Owner, Admin, Editor, Viewer | Whole org or one App | The module's actions by level |

- **Org-level changes**: the settings that apply to the whole org, or in a single-org installation to the whole
  installation, are Org Admin's and Org Owner's only. They're `platform:settings:manage` (the org's name, logo and
  settings), `platform:org:manage` (the org tenant), `platform:auth:manage` (sign-in settings) and
  `platform:license:manage` (the license and seats), and an extension's change and remove actions for org-wide
  settings, such as the enterprise edition's single sign-on. Security Admin and User Admin keep their own areas:
  roles, permissions, policies and the audit log; and users, teams and their role assignments.
- **Custom roles** are made of permission sets: rules that Allow or Deny actions on a resource type, everywhere the
  role is assigned, in chosen Apps, or on chosen resources. A rule can only narrow where its role is assigned.
- **Conditions**: a rule can also carry conditions, which all must hold. There are three kinds:
  - **Attribute is**: one of the resource type's declared `attributes` is one of 1 to 20 values. When the attribute
    declares its values, only those are accepted. A check that doesn't pass the attribute matches no such condition,
    so a Deny that tests it doesn't apply to that check. Declare an attribute every resource of the type has with
    `required: true`: a check that leaves it out is then denied, in the console and in Go and Python backends, and
    thrown as an `AuthzUsageError` outside production. Tags have no such switch: pass a resource's tags on every
    check.
  - **Tag is**: a tag is one of 1 to 20 values, on types with `tags` (the default).
  - **Only resources the person created**: the resource's `createdBy` is the person. Platform types don't record a
    creator, so it's only for module types.

  Conditions need no license. They only narrow a rule. A stored condition that no longer fits its type fails closed:
  for example, an attribute or value the module stopped declaring, tags turned off, or a kind this version doesn't
  know. An Allow with such a condition grants nothing, and a Deny applies without the condition. The rule's summary,
  in the policies list and the simulator, reads "an unavailable condition" with the reason, and the builder names the
  problem when the set is reviewed.
- **Guardrails** are Deny rules for the whole org or chosen Apps that apply to everyone, except roles an Org Owner
  exempts, and only where those roles are assigned. Giving out an exempt role, by assigning it, inviting with it,
  adding to a team that holds it or a key for a service account that holds it, is an Org Owner's decision too.
- **Deny always wins**, whatever the roles, scopes or order.
- **Per-App platform actions**: `platform:apikey:manage` and `platform:audit:read`, like `platform:role:assign` and
  `platform:cloudaccount:*`, can be granted for the whole org or for chosen Apps. In an App, they cover that App's
  service accounts and its audit records ([keys.md](keys.md), [audit.md](audit.md)).
- **Granting**: an admin can grant only what they hold, where they hold it. Org Owners can grant anything. The admin's
  own Deny rules count: an admin denied production projects can't grant reading every project, but can grant reading
  the ones the Deny doesn't reach, or a role that has the same Deny.
  Adding someone to a team counts as granting the team's roles, so it follows the same rule.
  Taking a Deny away counts as granting what it withheld: unassigning or removing its role, taking its permission
  set out of a role, changing or removing the set, or removing someone from a team that holds it.
- **Lockout**: no change can leave an org without an Org Owner, or without anyone able to manage roles and permissions.
- **History**: every save is a new version, and rolling back saves the earlier rules as a new version.

### The screens

A console serves them under Admin › Security: Roles, Policies, and Policy simulator, which has an Effective
permissions tab. Other products mount them on pages protected with `requireAccess`, passing the page's capability map:

| Screen | Page action | Capabilities to pass |
| --- | --- | --- |
| `RolesScreen` | `platform:role:read` | `platform:role:read`, `platform:role:manage`, `platform:role:assign`, `platform:policy:read` |
| `PermissionSetsScreen` | `platform:policy:read` | `platform:policy:read`, `platform:policy:manage`, `platform:guardrail:exempt` |
| `PolicySimulatorScreen` | `platform:policy:read` | `platform:policy:read` |
| `EffectivePermissionsScreen` | `platform:policy:read` | `platform:policy:read` |

The server functions behind them are exported from `@avrik-ai/core-platform/server` for products' own code:
`assignRole`, `unassignRole`, `listAssignments`, `createRole`, `copyRole`, `updateRole`, `removeRole`,
`savePermissionSet`, `previewPermissionSet`, `rollbackPermissionSet`, `removePermissionSet` and the rest. The Users and
Teams screens use the same ones.

### The simulator and effective permissions

Both need `platform:policy:read`, and neither shows Cedar.

- **`simulate(access, { principal, action, resource })`** answers whether a user or service account may take an action
  on a resource, and names the role, permission set and rule, guardrail or license gate that decided it.
- **`effectivePermissions(access, { principal, appId, module })`** lists, for each module's actions, whether the
  principal is allowed, allowed on some resources, or denied, with any limits. People see their own under
  Settings › My access.

### Testing your module

`authorizationMatrix(authz)` lists, for every action, the cases you must prove: no roles, a role in another App and
another org's resource are all not found, and a holder of the right role is allowed. Run each case against your real
route or action; [tests/db/authz/matrix.test.ts](../tests/db/authz/matrix.test.ts) shows how. In a console,
`cp.routes()` lists every page with the action it checks.

## 4. Operator CLI

```bash
core-platform authz role assign --org acme --user admin@acme.com --role "Org Owner"   # a new org, or recovery
core-platform authz role unassign --org acme --team Analysts --role "Notes Editor" --app sales
core-platform authz role list --org acme [--user <email>] [--app <slug>]
core-platform authz policies show --org acme --permission-set "Read notes" [--version <n>]   # the only place Cedar is shown
core-platform authz backend-key create --name "Notes backend"
core-platform authz backend-key list
core-platform authz backend-key revoke --id <id>
```

- `role assign` and `role unassign` take `--user <email>`, `--team <name>` or `--service-account <name>`, and an
  optional `--app <slug>`.
- Each command takes `--database-url <url>`, which defaults to `DATABASE_URL`, and needs `@cedar-policy/cedar-wasm`
  installed. From this repository, run them as `pnpm core-platform authz …`.
- The CLI acts as the installation: it can assign any role, but it won't remove an org's last Org Owner.
- `core-platform seed` gives the seeded admin Org Owner of the demo org.

### Modules in Apps

A module's actions on a resource in an App are not found unless the module is on in that App
([directory.md](directory.md)). Platform actions and org-level resources aren't gated. The backend bundle carries each
App's modules as `appModules`, and the Go helper and the Python SDK apply the same rule.

### Paid modules (the entitlement gate)

A module whose declaration has `license: { required: true }` is paid. `defineModule()` copies it from the module's
`defineAppModule({ license: { required: true } })` ([console.md](console.md)). A paid module's actions are not found
unless the org holds an entitlement for it, on resources in Apps and at the org alike. The audit reason is
`module-not-entitled`. Platform actions aren't gated.

An org's entitlements come from its license key, the installation's key and its billing grants
([licensing.md](licensing.md)), and the gate follows the license's stages. For a paid module's action, the first step
that applies decides:

1. **No entitlement, or locked**: `module-not-entitled`.
2. **A bundle without `licensing`**, from an older producer: the entitlement's expiry alone decides.
3. **Read-only**, and the action's level isn't `read`: `module-read-only`. An action without a level counts as not
   reading.
4. **A seat limit**, and a user without a seat: `module-no-seat`. Service accounts never need seats.
5. **The resource's App is over a lowered App limit**: `module-over-limit`.
6. **Then**: the module-in-App check, and Cedar.

- **To the caller**, every one of these is not found. The reason is in the decision's audit record, in all three
  runtimes.
- **Times** are compared with the clock at decision time, so a stage starts, and an entitlement stops working, with no
  restart and no new bundle. In Go, that's the Authorizer's clock.
- **Reloading**: changes to an org's entitlements, licenses and seats bump its authorization version, so consoles and
  backends reload them. The installation's key bumps the built-ins, which reloads every org.
- **The fixtures** in [go/authz/testdata/fixtures.json](../go/authz/testdata/fixtures.json) cover every step, for
  TypeScript, Go and Python.

In the console, a page of a module the org isn't entitled to shows its upgrade screen instead of not found
([licensing.md](licensing.md), "The upgrade screen"). `Gate` explains a control the same way, from the module states
the console's `AccessProvider` holds.

### The bundle

The bundle is what backends download for each org. It's format 1, and these fields carry the module gates:

- `appModules`: each App's modules.
- `actions[].level`: each action's level.
- `paidModules`: the sorted ids of paid modules. A bundle without it applies no entitlement gate.
- `entitlements`: each module id's read-only start as an ISO time, or `null` for none. A service that doesn't read
  `licensing` keeps full use through grace and refuses from read-only on, which is stricter, never looser.
- `licensing`: each module's `readOnlyAt` and `lockedAt`, `seats` (the users with an effective seat, only with a seat
  limit), `overLimitSeats` and `overLimitApps`.
- `licenseKeys`: the keys covering the org, which `Authorizer.LicenseKeys` returns for a module's own
  `licensing.Verify`.
- `invalidLicenseKeys`: stored keys that fail verification now.

## 5. Backend services

Go and Python services make the same decisions without calling the console per request. They read what the console
publishes in its database and report what they decide through the audit inbox there, so a backend needs no path to
the console at all.

### Backends and the database

Register each backend once, as an operator:

```bash
core-platform trust backend add notes-api --by "Ada Lovelace"
```

It prints four settings, shown only then; keep them in the backend's secret store:

| Setting | What it is |
| --- | --- |
| `CORE_PLATFORM_BACKEND_ID` | The backend's id |
| `CORE_PLATFORM_BACKEND_KEY` | Its own signing key, `cbs1.…`. Only this backend has it |
| `CORE_PLATFORM_BUNDLE_KEY` | The key bundles are encrypted with, `cbk1.<version>.…`, for every installation key version |
| `CORE_PLATFORM_ROOT_PUBLIC_KEY` | The root public values it checks everything against, `cpp1.<version>.…`. Not secret |

Give it a database login in the `core_platform_backend` role ([database.md](database.md), section 4), which can read
only the published tables and add to the inbox.

- **What it reads**: every 15 seconds, a manifest signed with the installation's publishing key that names each org's
  bundle version and whether the org is locked, and expires after five minutes (`trust.publishExpirySeconds` on the
  console). Each org's bundle is encrypted and signed, and must be the version the manifest names. Anything that
  doesn't verify, a manifest older than one already read, or a locked org, denies. With no acceptable manifest, the
  last one is used until it expires, then every check denies. Each refusal logs a JSON line with `event`
  `core-platform.tamper` or `core-platform.stale`.
- **What it writes**: decision records and module events, in batches signed with its own key. Each process writes its
  own stream of numbered batches, each linked to the one before, and the console collects them every few seconds. A
  batch that isn't signed by an active backend, or is replayed or out of order, adds nothing and raises a tamper
  alert. Revoke a backend with `core-platform trust backend revoke notes-api --by …`; `trust backend list` shows each
  one's last report.
- **Revoking stops what a backend reports, not what it reads.** Every backend reads with the same bundle key, which
  comes from the installation key, so a revoked backend that keeps its settings can still read each org's roles,
  rules and members from the published tables, if it can still reach the database. When a backend's secrets may have
  leaked, also rotate the installation key and give the other backends their new settings: what's published after
  that is encrypted under a key the revoked one doesn't have. Taking away its database access stops it at once.
- **Rotating the installation key** ([security.md](security.md)): give backends the new bundle key and root public
  value alongside the old ones (both settings take several values, separated by commas) before running
  `core-platform trust rotate`. `core-platform trust backend secrets notes-api` prints them again.
- **Changes reach backends** within about 20 seconds: the console publishes every 5 seconds, and backends read the
  manifest every 15.

#### Wrapped secrets

A backend's secrets can be held wrapped by a cloud key service, the way the installation key can
([security.md](security.md), "Keys in a cloud key service"). Register it with the key service and key:

```bash
core-platform trust backend add notes-api --by "Ada Lovelace" --key-service aws-kms --key alias/notes-api
```

`CORE_PLATFORM_BACKEND_KEY` and `CORE_PLATFORM_BUNDLE_KEY` are then printed only wrapped, as `cpw1.…` values. The
backend unwraps them once at startup, straight from the key service, never through the console. It retries for 30
seconds if the key service can't be reached, then refuses to start. The root public values stay plain, since they
aren't secret. The backend never holds the installation key; it can unwrap only its own secrets.

- **Bound to the backend.** Each value is bound to this backend's id and to what it holds, its signing key or a
  version's bundle key. Another backend can't use it, and neither can the console.
- **A separate key, or limited access to one.** Backends can use their own key in the key service, apart from the
  installation key's. Or they can share it, with access limited to their own values:
  - **AWS KMS:** grant `kms:Decrypt` with the condition `StringLike` on `kms:EncryptionContext:core-platform` of
    `backend:<its id>:*`.
  - **Vault:** give each backend a policy on its own Transit key.
  - **Google Cloud KMS and Azure Key Vault:** their access rules can't test what a value is bound to, so give
    backends a separate key.
- **Moving.** `core-platform trust backend secrets notes-api --key-service … --key …` prints a backend's bundle keys
  wrapped for another key service or key, or plain without `--key-service`. Its signing key isn't stored, so pass the
  current one to rewrap it too: `--backend-key -` reads it from standard input, plain or wrapped.

| Language | How it unwraps |
| --- | --- |
| Go | `trust.EnvSecretsWith(ctx, service)` with one of the modules `github.com/avrik-ai/core-platform/go/keyservice/awskms`, `…/gcpkms` or `…/azurekv`, from `awskms.New(ctx)`, `gcpkms.New(ctx)` or `azurekv.New()`. Vault Transit is built in and needs none, only `VAULT_ADDR` and a way to sign in. Each module has its own `go.mod`, so the cloud SDK stays out of the main module |
| Python | `trust.env_secrets()`, which loads the key service each value names. Install the extra: `avrik-core-platform[aws]`, `[gcp]` or `[azure]`; Vault Transit needs none |

The HTTP path from before, a backend credential (`acb_…`) from `core-platform authz backend-key create` with
`BaseURL` and `Credential`, still works, and will be removed.

### Go

```go
import (
	"database/sql"

	_ "github.com/jackc/pgx/v5/stdlib" // or any Postgres driver
	"github.com/avrik-ai/core-platform/go/auth"
	"github.com/avrik-ai/core-platform/go/authz"
	"github.com/avrik-ai/core-platform/go/trust"
)

db, err := sql.Open("pgx", os.Getenv("DATABASE_URL")) // a core_platform_backend login
secrets, err := trust.EnvSecrets()
source := authz.NewDatabaseSource(db, secrets, authz.DatabaseOptions{})

verifier, err := auth.NewVerifier(ctx, auth.VerifierOptions{Issuer: "https://console.example.com", KeySource: source.TokenKeys})
authorizer, err := authz.NewAuthorizer(ctx, authz.Options{
	Source:   source,
	SpoolDir: "/var/lib/notes/authz-spool", // persistent storage
})
defer authorizer.Close(ctx)

claims, _ := auth.ClaimsFromContext(r.Context()) // the token verifier's middleware
decision, err := authorizer.Authorize(ctx, claims, "notes:note:update", authz.Resource{Type: "notes::Note", ID: id, AppID: appID})
if err != nil || !decision.Allowed {
	authz.NotFound(w)
	return
}
```

- **Freshness**: each org's bundle is read on first use and checked again every 30 seconds (`Refresh`, at most 60)
  against the manifest's version. Refreshes run in the background, so checks never wait on the database while they
  have a bundle under 60 seconds old. If the database can't be read, the last bundle is used while the last manifest
  lasts, then checks deny. So in this mode `MaxStale` isn't the bound on how old a bundle can be: the manifest's
  lifetime is, five minutes unless the console sets `trust.publishExpirySeconds`, and a process that has just started
  accepts a manifest up to that old. Lower that setting if a removed grant must stop working sooner while the
  database is unreachable or a copy of it is replayed.
- **Audit**: every decision is written to a local spool file and fsynced before `Authorize` returns. Concurrent checks
  share one fsync, and a background sender adds them to the inbox every 2 seconds without holding up new ones. A record that
  can't be written, one the console would refuse (such as a resource id over 200 characters), or a full spool
  (`SpoolMax`, 100 MB by default) while the console is unreachable, denies the check.
- **Refused records**: a record the console refuses anyway, for example for an org removed meanwhile or one over 24
  hours old after a long outage, is moved to `<spool file>.rejected` and logged, and the rest are sent. Nothing reads
  that file again; review it, then remove it. It counts toward the spool's limit, so checks deny if the console keeps
  refusing records, such as when the host's clock is over 10 minutes fast. A refusal that names no record is retried.
- **Where to put the spool**: in a folder only the backend's user can write, on persistent storage. A backend delivers
  the files its earlier processes left there, and only those: a file another user owns, one that others can write,
  or a symbolic link is left alone and logged, since in a shared folder such as the system's temporary one another
  local user could have put it there. On AWS Lambda, `/tmp` disappears with the instance, so use an EFS
  mount; the authorizer warns when the spool is on a temporary filesystem. Network filesystems such as EFS add fsync
  time to each check. Several processes can share a directory: each writes its own locked file, and files left by
  exited processes are sent by the others. A custom `Audit` sink can send records to another durable store.
- **Batches**: `Filter` checks a list and writes one record for it, or one per resource type when the list mixes types.
- **Module events**: `RecordEvent` checks a declared event against the org's bundle, then writes it to the same spool
  and returns its id. It's delivered with the decisions, sharing their limit and `.rejected` file. With no caller (a
  scheduled job), pass `nil` and set `Org`: the audit log shows the `system` actor with the credential's name.

```go
id, err := authorizer.RecordEvent(ctx, claims, authz.Event{
	Action:   "notes:note:export",
	Resource: &authz.EventResource{Type: "notes::Note", ID: note.ID, AppID: note.AppID},
	Details:  map[string]any{"length": len(note.Body)},
})
var refused *authz.EventError
if errors.As(err, &refused) { /* refused.Reason */ }
```

### Python

The Python SDK's `Authorizer` (`avrik_core_platform.authz`) works like the Go helper: the same bundle refresh and
freshness rules, the same checks before deciding, and the same spool format, so Go and Python processes can share a
spool folder.

```python
import psycopg
from avrik_core_platform import trust
from avrik_core_platform.auth import Verifier
from avrik_core_platform.authz import Authorizer, DatabaseSource, Resource

source = DatabaseSource(lambda: psycopg.connect(os.environ["DATABASE_URL"]), trust.env_secrets())
verifier = Verifier("https://console.example.com", key_source=source.token_keys)
authorizer = Authorizer(source=source, spool_dir="/var/lib/notes/authz-spool")

decision = authorizer.check(claims, "notes:note:update", Resource(type="notes::Note", id=note_id, app_id=app_id))
if not decision.allowed:
    return not_found()  # the same answer as for a missing resource
```

Its FastAPI and gRPC integrations answer denials with 404 and `NOT_FOUND`, and `record_event` records module events as
`RecordEvent` does. See [python.md](python.md).

## 6. Tests and local CI

For contributors to core-platform:

| Command | What it runs |
| --- | --- |
| `pnpm test tests/unit/authz` | Compiler, summaries, declarations, loader and client helpers |
| `pnpm test:db tests/db/authz` | Integration tests against real Postgres, including the Go service end to end |
| `pnpm test:perf` | The latency targets, in an org with 500 roles, 2,000 rules and 10,000 assignments, run alone |
| `pnpm test:auth-e2e` | The screens and the sample module in the test app, with accessibility checks |
| `cd go && go test ./...` | The Go authorizer, including parity with the shared fixtures |
| `pnpm ci:local --only=go,python,db` | The same in local CI, with the Python SDK and its tests against the console |

The shared fixtures in `go/authz/testdata/fixtures.json` are regenerated from `tests/authz/scenarios.ts` with
`UPDATE_AUTHZ_FIXTURES=1 pnpm test:db tests/db/authz/fixtures.test.ts` after a change to the compiler or loader.
