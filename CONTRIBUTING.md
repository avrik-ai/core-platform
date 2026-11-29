# Contributing to core-platform

Thanks for helping. Bug reports, feature requests and pull requests are all welcome. Everyone taking part follows the
[code of conduct](CODE_OF_CONDUCT.md).

## Before you start

- **Bugs**: open an [issue](https://github.com/avrik-ai/core-platform/issues) with the steps to reproduce it, or send a
  pull request that fixes it with a test that fails without the fix.
- **Features**: open an issue first and describe the use case it serves. A maintainer agrees the scope and design with
  you before you write code, so your work isn't wasted on something that can't be merged.
- **Security problems**: don't open a public issue. Report them privately, as [SECURITY.md](SECURITY.md) describes.

## What belongs here

core-platform is the source-available edition of the platform. Enterprise features, enterprise SSO and SCIM
provisioning, live in the commercial edition, core-platform-ee, which builds on this package through its
public extension points. Pull requests that add EE features here can't be accepted.

The security baseline is always here and never EE-only: server-side authorization with Cedar, explicit deny, failing
closed, full audit, password sign-in and sessions, orgs, users, teams, Apps, built-in roles, API keys, service accounts,
the Go and Python SDKs, and every security fix. [docs/editions.md](docs/editions.md) lists the split.

## Setting up

You need Docker, Node with corepack, Go 1.26 or later and uv 0.13.0.

```bash
corepack enable
pnpm install
cd python && uv sync && cd ..
docker compose up        # the console on http://localhost:3000, admin@example.com / core-platform-dev
```

[README.md](README.md) lists every command, and [docs/architecture.md](docs/architecture.md) explains how the pieces fit
together. The rules reviews catch most often:

- Never hand-edit `src/ui/components/`. Change it through `scripts/apply-ui-transforms.ts`.
- Use theme tokens only; hard-coded colors, fonts, radius and spacing fail `pnpm check:tokens`.
- Every route under `/api/core-platform/v1` has an `api` description. Run `pnpm api:generate` after changing one.
- After changing `src/db/schema`, run `pnpm db:generate`. Never edit a migration already on `main`.
- Every route, action and screen needs an authorization test that tries the forbidden path, not only the allowed one.
- Never use `export *` in `src/ui/index.ts`; it makes every page load every component.
- Keep the playground mock-only: no server actions, API routes or real data. `pnpm check:playground` enforces it.

## Sending a pull request

1. **Sign off every commit** with the [Developer Certificate of Origin](https://developercertificate.org): commit with
   `git commit -s`, which adds a `Signed-off-by: Your Name <you@example.com>` line. It certifies that you wrote the
   change or have the right to submit it under the project's license. Pull requests with unsigned commits can't be
   merged; `git rebase --signoff main` adds the line to commits you've already made.
2. **Record the version impact** with `pnpm changeset` when you change anything in the contract: the package entry
   points, the module API, the REST API, the Go module, the Python package, action names or the `core_platform` schema.
   Minor versions are additive only; a breaking change needs a major version.
3. **Run `pnpm ci:local`** and say in the pull request that it passed. The project has no hosted CI, so a maintainer
   runs it again before merging. `pnpm ci:local --only=check,db` runs part of it while you work.

## AI-assisted contributions

You may use AI coding assistants. You're the author of what you submit: review and test every change, make sure it
doesn't reproduce code under a license that's incompatible with this project's, and sign it off as your own under the
DCO. If an assistant wrote a substantial part of a commit, you can say so with a `Co-Authored-By:` trailer, as the
maintainers do for work done with Claude Code.

## License of contributions

core-platform is distributed under the Business Source License 1.1 ([LICENSING.md](LICENSING.md)), and ModelX AI, Inc.,
whose brand Avrik AI is, is its licensor. Contributions are accepted under the Apache License, Version 2.0, which lets
ModelX AI, Inc. include them in core-platform under the BSL; each contribution also stays available under Apache-2.0
from its author. Contributors keep the copyright in their contributions. [CONTRIBUTORS.md](CONTRIBUTORS.md) lists the maintainer and contributors;
add yourself in your first pull request if you'd like to be listed.
