# core-platform

The foundation for multi-tenant B2B products: sign-in, organizations, teams and workspaces, Cedar-based authorization,
API keys and service accounts, an audit log, licensing for paid modules, and a brandable admin console. It runs inside
your product's Next.js console, and your Go and Python services use the same identities and permissions through small
SDKs.

- **Authentication**: email and password, social sign-in, sessions, account recovery, and short-lived tokens for
  services, command-line tools and agents.
- **Orgs, teams and workspaces**: invitations, memberships, single-org or multi-org installations.
- **Authorization**: built-in and custom roles with Allow and Deny rules, guardrails, a policy simulator, and the same
  decisions in TypeScript, Go and Python. Admins never write policy code.
- **API keys and the audit log**: service accounts, personal tokens, key rotation, and a searchable, exportable record
  of every decision and admin change.
- **A console you brand**: platform screens, a module system for your own features, and a design system of components
  and data widgets built on theme tokens.

[docs/](docs/README.md) has the architecture and the guides.

## License

core-platform is source-available under the [Business Source License 1.1](LICENSE). Non-production use is free for
everyone, and production use is free for organizations with under US$5M in annual recurring revenue (ARR) and under
US$5M in total funding. An organization with ARR of US$5M or more, or total funding of US$5M or more, needs a
commercial license for production use. Each version becomes Apache-2.0 four years after it's published.
[LICENSING.md](LICENSING.md) explains the terms.

Enterprise features, such as enterprise single sign-on and SCIM provisioning, are in a separate commercial edition that
builds on this package ([docs/editions.md](docs/editions.md)).

## Contributing

Bug reports and requests are welcome through [issues](https://github.com/avrik-ai/core-platform/issues), and pull
requests with a DCO sign-off on every commit. [CONTRIBUTING.md](CONTRIBUTING.md) says how. Report security problems
privately, as [SECURITY.md](SECURITY.md) describes. [CONTRIBUTORS.md](CONTRIBUTORS.md) lists the maintainer and
contributors.

## Testing

This project doesn't use hosted CI: the only workflow publishes releases, and runs no tests. Run everything locally, and
pass it before merging:

```bash
pnpm ci:local
```

It needs Docker, pnpm, Go 1.26 or later and uv 0.13.0, takes about 45 minutes for every job, and tests a copy of what
git would commit. Run part of it with `--only`, for example `pnpm ci:local --only=check,e2e`. Jobs: `check`, `changeset`, `db`
(database tests on Postgres 16 and 18), `go` (the Go module), `python` (the Python SDK on Python 3.12 and 3.13),
`consumer`, `e2e`, `auth-e2e` (authentication screens
against Postgres), `console-e2e` (the reference console against Postgres), `console-timings` (the console's timing
targets, run alone), `visual`, `clean-checkout` and `release` (a release rehearsal against local registries, and the
product starter run from it with one `docker compose up`).

## Quick start: the console and the playground

```bash
docker compose up
```

This starts:

- **The reference console** on <http://localhost:3000>, a product built from the example modules (Notes, Reports and
  Status) on real Postgres. Sign in as `admin@example.com` with the development password `core-platform-dev`, then open
  `/sales/notes/notes`. It runs as a single-org installation, the default, so its addresses carry no org; see
  [docs/console.md](docs/console.md) and, for multi-org installations, [docs/directory.md](docs/directory.md).
- **The playground** on <http://localhost:3001>, showing every component, widget and platform screen, with mock data
  only.
- **Postgres** on localhost:5432, migrated (the platform, then the Notes module) and seeded with the demo org (`demo`),
  Apps and people. Seed data is for development only.

It needs ports 3000, 3001 and 5432 free; set `CORE_PLATFORM_DB_PORT` to move Postgres.

To work on them directly, run `corepack enable && pnpm install`, then `pnpm dev` for the playground, or, with
`DATABASE_URL` set, `pnpm core-platform migrate && pnpm example:migrate && pnpm core-platform seed && pnpm example:seed
&& pnpm console` for the console on port 3200 (the seeds need `CORE_PLATFORM_ALLOW_SEED=true`).

## Install

Products use Next.js 16, React 19 and Tailwind CSS 4. The package ships TypeScript source, so Next.js compiles it
with your app.

```bash
pnpm add @avrik-ai/core-platform
```

```ts
// next.config.ts
const nextConfig = {
  transpilePackages: ["@avrik-ai/core-platform"],
  experimental: { optimizePackageImports: ["@avrik-ai/core-platform"] },
};

export default nextConfig;
```

`optimizePackageImports` keeps unused components out of each page's JavaScript. Your `tsconfig.json` needs
`"moduleResolution": "bundler"`.

```css
/* app/globals.css: the order matters */
@import "tailwindcss";
@import "@avrik-ai/core-platform/ui/styles.css";
```

Mount the providers once in your root layout. `suppressHydrationWarning` is required for theme switching.
`Tooltip` and sidebar tooltips need `TooltipProvider`, and toasts need `Toaster`.

```tsx
// app/layout.tsx
import { ThemeProvider, Toaster, TooltipProvider } from "@avrik-ai/core-platform/ui";

import "./globals.css";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <ThemeProvider>
          <TooltipProvider>
            {children}
            <Toaster />
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
```

Then import components from `@avrik-ai/core-platform/ui`. [COMPONENTS.md](COMPONENTS.md) documents all of them, with
examples.

```tsx
import { Button, Card, CardContent, CardHeader, CardTitle } from "@avrik-ai/core-platform/ui";
```

Minimum browsers: Safari 16.4, Chrome 111 and Firefox 128.

## Database

The platform's data lives in the Postgres schema `core_platform`, defined and migrated by `@avrik-ai/core-platform/db`.
Products keep their own data in their own schema and reference platform records with foreign keys. Install the
optional peers to use it:

```bash
pnpm add drizzle-orm pg
```

Run platform migrations as a deployment step, before your product's own, never on application startup:

```bash
DATABASE_URL=postgres://... pnpm exec core-platform migrate
```

Database tests run against real Postgres in a container with `pnpm test:db`, and need Docker. `pnpm test:perf` runs the authorization latency targets on their own.

[docs/database.md](docs/database.md) covers a product's drizzle-kit setup, foreign keys, deploy order, read-only access
for Go and Python services, AWS Lambda, and how the schema changes between versions.

## Authentication

`@avrik-ai/core-platform/server` signs people in with a password, Google, GitHub or Microsoft, enforces sign-in
requirements for an org's domains, and authenticates services with API keys, personal tokens and short-lived tokens.
`@avrik-ai/core-platform/platform` has the sign-in screens, and the `go/` module verifies tokens in Go.
[docs/auth.md](docs/auth.md) covers mounting the handlers, the options, sign-in requirements, and verifying tokens in Go
and Python.

| Command | Purpose |
| --- | --- |
| `pnpm auth-app` | The authentication test app on port 3100, against `DATABASE_URL` |
| `pnpm test:auth-e2e` | The authentication and authorization screens' end-to-end and accessibility tests against the test app |
| `cd go && go test ./...` | The Go verifier and authorizer, which need Go 1.26 or later |
| `pnpm python:test`, `pnpm python:lint` | The Python SDK's tests, and ruff and strict pyright, in `python/` with uv 0.13.0 (docs/python.md) |
| `UPDATE_AUTHZ_FIXTURES=1 pnpm test:db tests/db/authz/fixtures.test.ts` | Regenerate the shared authorization fixtures |
| `UPDATE_LICENSE_FIXTURES=1 pnpm test tests/unit/license/fixtures.test.ts` | Regenerate the shared license fixtures |
| `pnpm core-platform authz …` | The authorization operator CLI (docs/authz.md) |
| `pnpm core-platform signin requirements list\|remove` | List and lift sign-in requirements (docs/auth.md) |
| `pnpm check:editions` | Fails when anything names, imports or depends on the enterprise edition (docs/editions.md) |
| `pnpm core-platform org …`, `pnpm core-platform apps enable-module …` | The org and App operator CLI: create and restore orgs, housekeeping, turn modules on in Apps (docs/directory.md) |
| `pnpm core-platform license …`, `pnpm core-platform entitlements …` | The licensing operator CLI: the installation's license key, and billing grants (docs/licensing.md) |
| `pnpm console` | The reference console on port 3200, against `DATABASE_URL` (docs/console.md) |
| `pnpm example:migrate` | The example Notes module's migrations, after `core-platform migrate` |
| `pnpm example:seed` | The reference console's development data, after `core-platform seed`. Needs `CORE_PLATFORM_ALLOW_SEED=true` |
| `pnpm example:license env\|sign\|notices` | Development license keys for the reference console (docs/licensing.md) |
| `pnpm test:console-e2e` | The console's end-to-end, authorization matrix and accessibility tests against a build of the reference console. Needs `DATABASE_URL` |


## Authorization

`createCorePlatformAuthz()` in `@avrik-ai/core-platform/server` decides who can see and do what, with Cedar on the
server: `requireAccess()`, `authorizeRequest()` and `getAccess()` protect pages, actions and APIs, and every decision is
audited. Modules declare their actions with `defineModuleAuthorization()`. The Roles, Permission sets, Policy
simulator and Effective permissions screens are in `@avrik-ai/core-platform/platform`, and the `go/authz` package makes
the same decisions in Go backends. The Python SDK, `avrik-core-platform` on PyPI, does the same for Python backends,
with FastAPI and gRPC integrations ([docs/python.md](docs/python.md)). Modules also record their own events in the
audit log, such as "a report was exported", with `access.audit.record()` in the console and the same call in Go and
Python. [docs/authz.md](docs/authz.md) covers setup, the builder, module events, the CLI and backends.


## Orgs, users, teams and Apps

`createCorePlatformDirectory()` in `@avrik-ai/core-platform/server` lets orgs run themselves: invitations with roles,
members, teams, Apps with their members and modules, org settings and scheduled deletion, and each person's own
Settings. The screens and the org and App switchers are in `@avrik-ai/core-platform/platform`.
[docs/directory.md](docs/directory.md) covers setup, the screens and the CLI.

## Cloud accounts

`createCorePlatformCloud()` in `@avrik-ai/core-platform/server` connects customers' AWS accounts through a role each
customer creates with a generated template, checks them daily, and gives modules short-lived access for actions the
caller may perform, with no credential stored. The screens and an account picker are in `@avrik-ai/core-platform/platform`,
and `go/cloudaccess` and the Python SDK get the same access from Go and Python backends. [docs/cloud.md](docs/cloud.md) covers setup, modules,
scheduled checks and products' use.

## Licensing

Paid modules run with a license: a license key signed with the product's own key, which the Org Owner adds on Admin › General Settings › License and
modules, an installation key from `core-platform license install`, or a billing grant from `cp.licensing.grant()`.
Keys are verified offline, so air-gapped installs work. Expiring licenses warn Org Owners, then get a grace period, then
become read-only and finally locked, and no data is ever deleted. Seat and App limits apply to paid modules only. Paid
modules can check their license themselves with `verifyLicense()`, Go's `licensing.Verify()` or Python's
`avrik_core_platform.licensing.verify()`.
core-platform carries no license public keys: each product passes its own to `createConsole`.
[docs/licensing.md](docs/licensing.md) covers keys, stages, seats, billing grants, notices and module authors' use.

## Brand setup

Keep your brand in one folder. You never need to change package files or fork.

```text
brand/
├── brand.ts      # name and logos
└── theme.css     # optional color overrides
```

```ts
// brand/brand.ts
import { defineBrand } from "@avrik-ai/core-platform/ui";

export const brand = defineBrand({
  name: "Example Product",
  logo: { light: "/brand/logo.svg", dark: "/brand/logo-dark.svg", mark: "/brand/mark.svg" },
});
```

```css
/* brand/theme.css */
:root {
  --primary: oklch(0.51 0.23 277);
  --primary-foreground: oklch(0.98 0 0);
}

.dark {
  --primary: oklch(0.68 0.16 277);
  --primary-foreground: oklch(0.2 0.03 277);
}
```

Import the CSS after the package stylesheet, and wrap your app in the provider:

```css
@import "tailwindcss";
@import "@avrik-ai/core-platform/ui/styles.css";
@import "../brand/theme.css";
```

```tsx
<BrandProvider brand={brand}>{children}</BrandProvider>
```

Use `<BrandLogo />` and `useBrand()` to show the brand. Without a logo, `BrandLogo` shows the name as text. Without
a dark logo, it uses the light one.

- **Tokens you don't set** keep their platform defaults.
- **A value in `:root` also applies in dark mode** unless `.dark` sets its own, so set colors in both.
- **A [tweakcn](https://tweakcn.com) export** works as `theme.css` without changes. Its colors and radius apply;
  shadows, tracking and serif fonts aren't applied yet.

Check a brand file for unknown tokens and failing WCAG 2.2 AA contrast:

```bash
pnpm core-platform brand check brand/theme.css
```

It exits 1 on a contrast failure, or 0 with `--allow-contrast-failures`. Unknown tokens and `--spacing` only warn.
Brands are responsible for their own contrast: the package still renders colors that fail.

## Product repos

A product repo pins one published version and runs with one `docker compose up`: Postgres, the platform's migrations,
the product's, the seed, then the product's console and backend. [`examples/product`](examples/product) is the starter
products copy, and [docs/products.md](docs/products.md) covers the pin, live editing and deploy pipelines.

## Releases

This package follows [semantic versioning](https://semver.org), and [CHANGELOG.md](CHANGELOG.md) records every version.

- **Minor**: new exports, new optional props, and new tokens with defaults. Upgrading needs no code changes.
- **Major**: removing or renaming an export, prop, token or subpath, or changing a default in a way that breaks
  existing use. These ship with migration notes in the changelog.

Maintainers:

1. Add a changeset to any change under `src/` or `bin/` with `pnpm changeset`. `pnpm ci:local` fails without one.
2. `pnpm check:api` compares the public API and token names with the committed copies in `api/`. A removed or
   changed line fails unless the changeset is major, or nothing has been released yet. It can't see behavior changes,
   so reviewers check those.
3. After an intended API change, run `pnpm api:update` and commit the result.
4. Breaking changes need migration notes in the changeset.

To release, a maintainer runs one command from an up-to-date `main`:

```bash
pnpm release                 # everything
pnpm release --skip=image    # without the container image (or --skip=python, or --skip=image,python)
```

It refuses, publishing nothing, unless the branch is `main`, clean and equal to `origin/main`, changesets are pending,
the version isn't published anywhere yet, every license is allowed, and
the GitHub CLI is logged in. Then, on your machine, it runs `pnpm ci:local`, versions with Changesets (and
`python/pyproject.toml`) and commits `chore: release vX.Y.Z` with your git identity, tags `vX.Y.Z` and `go/vX.Y.Z`,
builds every artifact to prove they build, and pushes `main` and the tags.

The `vX.Y.Z` tag starts the release workflow, [`.github/workflows/release.yml`](.github/workflows/release.yml). It
runs no tests, only publishes, and needs no stored token:

| Part | Where it goes | How |
| --- | --- | --- |
| The npm package | npmjs.com, `@avrik-ai/core-platform` | npm Trusted Publishing |
| Its mirror | GitHub Packages, the same package, for projects that also install the enterprise edition | the run's own token |
| The Python package | PyPI, `avrik-core-platform` | PyPI Trusted Publishing |
| The GitHub release | the changelog's notes and `openapi.json` | the run's own token |

`pnpm release` follows the run and then checks each package is there. Each step, on your machine and in the workflow,
checks first whether it's done, so after a failure, run it again (or re-run the workflow's failed steps) to finish only
what's missing. Published versions are never overwritten. The Go module is released by the `go/vX.Y.Z` tag, and the
image, unless skipped, is pushed from your machine: `docker login ghcr.io` and arm64 emulation are needed for it.

Set up once:

- **npm**: npm only lets a trusted publisher be added to a package that exists, so `pnpm release` publishes the
  package's very first version from your machine, after `npm login`, with npm's two-factor approval. Then, on
  npmjs.com, add a trusted publisher to `@avrik-ai/core-platform`: GitHub Actions, organization `avrik-ai`, repository
  `core-platform`, workflow `release.yml`, environment `release`.
- **PyPI**: before the first release, add a pending trusted publisher for the project `avrik-core-platform` with the
  same repository, workflow and environment.
- **GitHub**: Actions enabled for the repository. Give the `release` environment required reviewers to approve each
  publish.

- **Prereleases**: while Changesets is in prerelease mode (`pnpm changeset pre enter next`), releases are versions such
  as `0.1.0-next.0`, published under the `next` dist-tag and marked as prereleases on GitHub; PyPI gets `0.1.0rc0`.
  `pnpm changeset pre exit` returns to normal versions.
- **Emulation**, once per machine: `docker run --privileged --rm tonistiigi/binfmt --install arm64`.
- **The GitHub CLI** is `gh`, or the command in `GH`, such as `GH="mise exec gh@2.81.0 -- gh"`.
- **Rehearsing**: `pnpm release --rehearsal --npm-registry <url> --mirror-registry <url> --image-registry <host:port>
  --python-index <url> --goproxy <dir> --out <dir>` does the same against local registries. `pnpm ci:local --only=release` runs one end to end in a
  scratch copy and checks what it published.

The `@avrik-ai` npm scope is Avrik's. Before the first release, review the public names in `COMPONENTS.md` and
`api/`, because those become hard to change once published.

## License

Copyright (c) 2026 ModelX AI, Inc. Avrik AI is a brand of ModelX AI, Inc.

[Business Source License 1.1](LICENSE). Non-production use is free for everyone, and production use is free for
organizations with under US$5M in annual recurring revenue (ARR) and under US$5M in total funding. An organization
with ARR of US$5M or more, or total funding of US$5M or more, needs a commercial license for production use. Each
version becomes Apache-2.0 four years after it's published. [LICENSING.md](LICENSING.md) explains the terms. Third-party code is credited in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
