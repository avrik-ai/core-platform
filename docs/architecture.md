# Architecture

core-platform is the shared foundation for multi-tenant B2B products. It provides sign-in, organizations, teams,
workspaces, authorization, API keys, an audit log, licensing and an admin console, so a product team builds its own
features instead of rebuilding these. It runs inside the product's Next.js console, and product backends written in Go
or Python use the same identities and authorization rules through small SDKs.

This page explains how the pieces fit together. The guides in this folder ([README.md](README.md)) cover each area in
detail.

## Goals and non-goals

**Goals**

- Build identity, orgs, teams, workspaces, cloud accounts, roles and policies, API keys and audit once, and reuse them in
  every product.
- Let a product run on its own, or as one module among several inside a host console, with the same code.
- Decide every authorization question on the server, for every page, action and API, so changing a URL never grants
  access.
- Let each customer turn modules on per org (entitlement) and per workspace (enablement).
- Start from a clean checkout with one command.

**Non-goals**

- Product landing pages and product dashboards. Each product owns these; the platform provides the slots and the
  building blocks.
- A new identity provider or policy engine. The platform uses [Better Auth](https://www.better-auth.com) for
  authentication and [Cedar](https://www.cedarpolicy.com) for authorization.
- Plugins loaded at runtime. Modules are composed when the console is built and switched on or off at runtime.

## The pieces

| Piece | What it is | Where |
| --- | --- | --- |
| The npm package | `@avrik-ai/core-platform`: UI components, platform screens, server code, database schema and migrations, and the `core-platform` CLI | [`src/`](../src), [`bin/`](../bin) |
| The Go module | `github.com/avrik-ai/core-platform/go`: token verification, authorization, cloud access and licensing for Go services | [`go/`](../go) |
| The Python package | `avrik-core-platform`: the same for Python services, with FastAPI and gRPC helpers | [`python/`](../python) |
| The image | The reference console as a container, with the CLI for migrations and seeding | [`Dockerfile`](../Dockerfile) |
| Examples | A reference console, a standalone console, an example module and a product starter | [`examples/`](../examples) |

The npm package has separate entry points, so a page only loads what it uses:

| Entry point | Contents |
| --- | --- |
| `@avrik-ai/core-platform/ui` | The design system: components, theme tokens and data widgets ([COMPONENTS.md](../COMPONENTS.md)) |
| `@avrik-ai/core-platform/ui/styles.css` | The base styles and default theme |
| `@avrik-ai/core-platform/platform` | Client-side platform screens and hooks: sign-in, settings, admin screens, `<Gate>`, `useAccess()` |
| `@avrik-ai/core-platform/server` | Server-side code: `createConsole()`, `defineModule()`, authentication, `authorize()`, licensing, audit |
| `@avrik-ai/core-platform/db` | The Drizzle schema for the `core_platform` Postgres schema, and `migrateCorePlatform()` |
| `@avrik-ai/core-platform/api` | A typed client for the REST API, generated from its OpenAPI description |
| `@avrik-ai/core-platform/identity` | Single sign-on and SCIM, for consoles that include them ([identity-providers.md](identity-providers.md)) |
| `@avrik-ai/core-platform/extensions` | The extension points that add-on packages use ([extensions.md](extensions.md)) |

## How a request is served

There is no separate platform server. The platform runs inside each product's Next.js console:

```text
Browser ──▶ Product console (Next.js)
              ├─ core-platform: sign-in, sessions, orgs, admin screens, authorize(), audit
              ├─ Product modules: the product's own pages and actions
              └─ Postgres: core_platform schema + the product's own schema

Go / Python services ──▶ verify the console's short-lived tokens locally (published keys)
                     ──▶ authorize locally with the same Cedar policies (a per-org bundle, cached)
                     ──▶ send decision records back to the console's audit log
```

| Concern | Where it runs |
| --- | --- |
| Sign-in, sessions, org, team, user and workspace management | `@avrik-ai/core-platform/server`, inside the console |
| Authorization for pages, actions and API routes | `authorize()` on the console's server, with Cedar compiled to WebAssembly |
| Authorization in product backends | The Go module (cedar-go) or the Python package (cedarpy), at each API boundary |
| Command-line tools, SDKs, agents and MCP servers | The REST API under `/api/core-platform/v1`, described in OpenAPI ([api.md](api.md)) |
| Platform data | The Postgres schema `core_platform` |

Backends never call the console per request. They verify tokens with the console's published keys, and they fetch each
org's authorization bundle once and keep it cached until it changes.

## Data

All platform tables live in one Postgres schema, `core_platform`, which only the platform's migrations change. A
product keeps its own data in its own schema and refers to platform records with foreign keys ([database.md](database.md)).

| Area | Tables |
| --- | --- |
| Identity | `users`, `orgs`, `org_members`, `invitations`, `teams`, `team_members` |
| Sign-in | Better Auth's `sessions`, `accounts`, `verifications`, `jwks`, `rate_limits`, plus `sign_in_failures` and `sign_in_requirements` |
| Workspaces | `apps`, with each module's on/off state and settings |
| Authorization | `roles`, `permission_sets`, `permission_set_versions`, `role_permission_sets`, `role_assignments`, `policies`, `authz_versions`, `backend_credentials` |
| Credentials | `service_accounts`, `api_keys`, with rate and refusal tracking |
| Audit | `audit_log`, append-only |
| Modules and licensing | `module_registry`, `entitlements`, `licenses`, `module_seats`, `license_notices`, `installation` |
| Cloud accounts | `cloud_accounts`, `cloud_connections`, `cloud_account_apps`, `cloud_account_checks` |

- Orgs, workspaces, teams, users and service accounts are marked as removed rather than deleted, so every reference
  keeps resolving and the audit log stays complete.
- The database enforces same-org links, uniqueness and append-only audit records. Which org's rows a request may read
  is decided by authorization on the server, not by the database.
- Migrations ship inside the npm package. A deploy runs `core-platform migrate` and then the product's own migrations,
  as a one-off task, never when the console starts ([database.md](database.md), "Deploying").
- Go and Python services get a read-only database role for `core_platform`; they never write to it.

## Authentication

- Better Auth, with its tables in `core_platform`: email and password, social sign-in (Google, GitHub, Microsoft),
  email verification, account recovery and session limits.
- The current org is part of the session. Orgs, teams and memberships are the platform's own tables, so there is one
  authorization system, not two.
- Sessions sign people in to the console. Short-lived signed tokens, verified against published keys, let Go and Python
  services, command-line tools and agents act for a person or a service account.
- Service accounts and their API keys, and personal API tokens, are hashed at rest and scoped to an org or a workspace
  ([keys.md](keys.md)).
- An org can require a domain's people to sign in through a particular provider, such as an enterprise identity
  provider added by an extension.

Details are in [auth.md](auth.md).

## Authorization

Every authorization question is answered on the server by Cedar. The browser only ever receives decisions, never
policies.

- **Principals:** users, teams and service accounts. People belong to teams; any of them can hold role assignments.
- **Resources:** an org contains workspaces (Apps), and workspaces contain each module's resources.
- **Actions:** named per module, such as `platform:user:manage` or `notes:notebook:read`, with groups for wildcards.
- **Roles:** built-in roles for the platform and for each module, and custom roles built from permission sets. A role
  holds where it's assigned: the whole org, or one workspace.
- **Rules:** a permission set is a named group of Allow and Deny rules, each choosing a module, a resource type, actions
  and a scope. Deny always wins.
- **Guardrails:** org-wide rules that no role can override.
- **Admins never write Cedar.** The permission builder stores rules as structured data, compiles them to Cedar,
  validates them against the schema every module contributes, and shows a plain-language summary and diff before saving.
  Every save is a new version that can be rolled back.
- **Explanations:** the policy simulator and the audit log translate a decision back to the role, permission set and
  rule that decided it.

Each request is checked at several layers:

1. **The proxy:** is the person signed in, and a member of the org and workspace in the URL?
2. **Pages and layouts:** `authorize()` for the page's action. A denial returns 404, so it doesn't reveal that the
   resource exists.
3. **Server actions and API routes:** every change calls `authorize()` again.
4. **Lists:** queries are scoped by workspace in SQL, then each page of results is checked in one batch.
5. **The UI:** components receive a map of what the person may do and hide or disable controls. This is a convenience;
   the server has already decided.
6. **Backends:** Go and Python services verify the token and decide with the same policies.

Every decision and every admin change is written to the audit log with the policies that determined it
([audit.md](audit.md)). Details are in [authz.md](authz.md).

## Modules and the console

A product is one or more modules. Each module declares its navigation, routes, workspace settings tabs, actions,
resource types and built-in roles with `defineModule()`. A console is composed from modules with `createConsole()`:

```ts
export const cp = createConsole({
  brand: productBrand,
  landing: () => import("./landing"),
  modules: [notesModule],
  database: drizzle(pool),
  auth: { baseURL, secret },
});
```

A host console passes several modules; a standalone product passes one. Modules are composed when the console is built,
and their routes load lazily.

Three gates decide whether a module's feature is available, all on the server:

| Gate | Question | Set by |
| --- | --- | --- |
| Entitlement | Does the org have this module? | A license key or a billing grant ([licensing.md](licensing.md)) |
| Enablement | Is the module turned on in this workspace? | A workspace admin |
| Permission | May this person take this action on this resource? | Roles and policies ([authz.md](authz.md)) |

The console's shell provides the sidebar, org and workspace switchers, breadcrumbs, command palette, user menu and
theme toggle, plus two menus:

- **Settings**, for every signed-in person: profile, preferences, account security, personal API tokens, their own
  access, and a read-only view of the org.
- **Admin**, for administrators, where each item appears only when the person may use it: general settings and the
  license, org details, users, teams, workspaces, service accounts and API keys, roles, policies, the policy simulator,
  authentication settings, the audit log, and cloud accounts.

The product owns its landing page, its dashboards (built from the platform's KPI, chart and table widgets), its own
screens and its own schema. Details are in [console.md](console.md).

## Branding

The platform has no fixed look. Every screen, including sign-in, Settings, Admin and email, takes the product's brand:
name, logos, favicon, fonts, email sender and links, and a theme of CSS variables for light and dark mode. Components
use theme tokens only; the build fails on hard-coded colors, fonts, radius or spacing. A theme exported from
[tweakcn](https://tweakcn.com) works as a brand file. See [theme-tokens.md](theme-tokens.md) and [console.md](console.md),
section 5.

## Licensing paid modules

Products can sell modules. A paid module runs only while the org is entitled to it, either through a license key or a
billing grant.

- **License keys** are signed with the product's own key and verified offline with the public keys the product passes
  to its console, so air-gapped installations need no network access. The platform carries no keys of its own.
- **Billing grants** let a hosted product's billing system grant modules directly.
- **Seats and workspace limits** apply only to paid modules.
- **When a license ends**, admins are warned beforehand, then a grace period applies, then the module becomes read-only,
  then locked. Data is never deleted.

Details are in [licensing.md](licensing.md). This is separate from the license of core-platform's own source code,
which is in [LICENSING.md](../LICENSING.md).

## Single sign-on, SCIM and extensions

A console can let orgs connect their own identity provider: single sign-on with OIDC or SAML, and SCIM provisioning of
people and teams. They're in an entry point of their own, so a product chooses to include them, and whoever runs the
console can turn either off ([identity-providers.md](identity-providers.md)).

They use the same public extension points that anyone can build on: sign-in providers, directory provisioning, Admin
screens and API routes ([extensions.md](extensions.md)).

## Deployment

- **One command locally:** `docker compose up` starts Postgres, runs the migrations and seed data, and starts the
  console and the playground.
- **A product** copies the starter in [`examples/product`](../examples/product), pins one platform version, and runs
  the same way ([products.md](products.md)).
- **In production:** run migrations as a deploy step, then the console. On serverless hosts, use a connection pooler
  such as RDS Proxy ([database.md](database.md), "Connections").
