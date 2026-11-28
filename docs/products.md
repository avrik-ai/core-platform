# Product repos

This guide covers how a product repository builds on a published core-platform version and runs with one command. The
starting point is [`examples/product`](../examples/product), which a product copies.

## 1. The starter

```text
examples/product/
├─ .env.example        CORE_PLATFORM_VERSION, the one pin, and the host ports
├─ compose.yaml        the one command
├─ console/            the product's console: console.ts, brand, landing page, route files, modules/notes
│  ├─ Dockerfile       one image for the console and every one-off task
│  ├─ settings.ts      settings from the environment, with development defaults
│  └─ seed.ts          the product's development data
└─ backend/            a small Go service that verifies the console's short-lived tokens with go/auth
   └─ Dockerfile
```

- **The console** is the set of files that [console.md](console.md) lists: `console.ts`, and one-line route files that
  re-export what `createConsole()` returns. The Notes module stands in for the product's own module, with its own
  `notes` schema and migrations. Replace it with yours.
- **The backend** is a placeholder for the product's own service. Every `/api/` request needs a short-lived token from
  the console, which the backend verifies against the console's published keys, with no call to the console per
  request ([auth.md](auth.md)). A real backend also authorizes each request with `go/authz` ([authz.md](authz.md)).

To start a product repository, copy the folder, then rename the brand, the module and the images.

The starter is a single-org installation, the default, so its addresses carry no org. Set `directory.orgs.mode` to
`"multi"` in `console.ts` for `/{org}/…` addresses ([directory.md](directory.md)).

## 2. One command

```bash
cp .env.example .env    # optional: the defaults apply without it
docker compose up
```

Compose builds the two images, then runs one-off tasks in order, each after the previous one exits 0:

```text
db → platform-migrate → product-migrate → seed → product-seed → console (:3000) + backend (:8080)
```

| Task | Command | What it does |
| --- | --- | --- |
| `platform-migrate` | `pnpm exec core-platform migrate` | The platform's migrations, from the package the console pins |
| `product-migrate` | `pnpm db:migrate` | The product's own schema, after the platform's ([database.md](database.md)) |
| `seed` | `pnpm exec core-platform seed` | The demo org `demo`, its App `demo-app`, and `admin@example.com` |
| `product-seed` | `pnpm db:seed` | Turns the product's modules on in the demo App, makes the admin their Owner, sets the development password and adds sample data |

Then sign in at <http://localhost:3000> as `admin@example.com` with the development password `core-platform-dev`, and
open <http://localhost:3000/demo-app/notes/notes>.

- **Platform migrations run from the product console's image.** The lockfile pins the package, and the package
  includes the CLI and the migrations. So the migrations always match the platform code the console runs, with no
  second pin to keep equal.
- **Never at startup.** Migrations and seeding are one-off tasks. When the console starts, it only records its modules
  ([console.md](console.md), section 6).
- **Seeding is for development.** Only the two seed tasks set `CORE_PLATFORM_ALLOW_SEED=true` and
  `NODE_ENV=development`. The image's default is `NODE_ENV=production`, where both seeds refuse to run.
- **The backend's issuer** is the console's public URL, `CORE_PLATFORM_BASE_URL`. Inside compose, the backend fetches
  the keys from `http://console:3000/api/core-platform/v1/auth/jwks` (`CORE_PLATFORM_JWKS_URL`).
- **Ports** come from `.env`: `CONSOLE_PORT`, `BACKEND_PORT` and `DB_PORT`.
- **Email**: compose sets `CORE_PLATFORM_ALLOW_CONSOLE_MAILER=1`, so sign-in and invitation links appear in the
  console's log.

To call the backend with a short-lived token:

```bash
curl -s -c cookies -H 'content-type: application/json' -H 'origin: http://localhost:3000' \
  -d '{"email":"admin@example.com","password":"core-platform-dev"}' http://localhost:3000/api/auth/sign-in/email
token=$(curl -s -b cookies -X POST -H 'content-type: application/json' -H 'origin: http://localhost:3000' \
  -d '{"appId":"019a0000-0000-7000-8000-000000000002"}' \
  http://localhost:3000/api/core-platform/v1/auth/token | node -p 'JSON.parse(require("fs").readFileSync(0)).token')
curl -s -H "authorization: Bearer $token" http://localhost:8080/api/whoami
```

`docker compose down --volumes` removes the database, so the next `up` migrates and seeds from scratch. A cold start,
with no images downloaded or built yet, takes under 10 minutes on a typical laptop.

## 3. The single pin

`CORE_PLATFORM_VERSION` in `.env.example` is the core-platform version the product uses. The two manifests pin the
same version, because package installs and Go builds read their own files:

| File | Pin |
| --- | --- |
| `.env` (from `.env.example`) | `CORE_PLATFORM_VERSION=X.Y.Z` |
| `console/package.json` | `"@avrik-ai/core-platform": "X.Y.Z"`, exact, with no range |
| `backend/go.mod` | `github.com/avrik-ai/core-platform/go vX.Y.Z` |

Both Dockerfiles fail the build, naming the files, when their pin differs from `CORE_PLATFORM_VERSION`, so the three
can't drift. Published versions never change, so a pinned version always gets the same package, Go module and image.

To install from a private registry or mirror, put an `.npmrc` next to `console/Dockerfile`. The build uses it to
install and doesn't keep it in the image.

### Upgrading

Change all three pins together, then refresh the lockfiles and rebuild:

```bash
sed -i 's/^CORE_PLATFORM_VERSION=.*/CORE_PLATFORM_VERSION=X.Y.Z/' .env .env.example
(cd console && pnpm add --save-exact @avrik-ai/core-platform@X.Y.Z)
(cd backend && go get github.com/avrik-ai/core-platform/go@vX.Y.Z && go mod tidy)
docker compose up --build
```

Read the changelog first: a major version lists what to change. The platform's migrations run with the next `up`.
Commit `console/pnpm-lock.yaml` and `backend/go.sum`. The starter ships with neither, because each
depends on the version; the console's build installs with `--frozen-lockfile` once the lockfile is there.

## 4. Live editing

Running `pnpm dev` against the composed database is optional:

```bash
docker compose up --wait && docker compose stop console   # the database, migrated and seeded
cd console && pnpm install && pnpm dev                    # http://localhost:3000, reloading as you edit
```

Without settings, the console uses the composed database on `localhost:5432` with development defaults
(`console/settings.ts`). Set `DATABASE_URL` if you changed `DB_PORT`. A production server refuses to start without
`DATABASE_URL`, `CORE_PLATFORM_BASE_URL` and `CORE_PLATFORM_AUTH_SECRET`.

After changing the module's schema, generate a migration with `pnpm db:generate`, and apply it with `pnpm db:migrate`.

## 5. Deploying

A deploy runs the same tasks as compose, as one-off jobs before the new version starts: the platform's migrations,
then the product's, then the new console and backend. Never seed a production database.

- **Pipelines that build the console's container** run `pnpm exec core-platform migrate` in it, as compose does.
- **Pipelines that don't build a container**, such as AWS Amplify or Lambda, run the platform's migrations with the
  published image at the same version:

  ```bash
  docker run --rm -e DATABASE_URL=postgres://... ghcr.io/avrik-ai/core-platform:X.Y.Z core-platform migrate
  ```

  The image is published for linux/amd64 and linux/arm64, runs as the `node` user, and has no development credentials.
  Its exit codes are the CLI's ([database.md](database.md#3-deploying)). Use exactly the version the console pins.
- **Settings**: `DATABASE_URL`, `CORE_PLATFORM_BASE_URL` (the console's public URL, which is also the tokens' issuer),
  `CORE_PLATFORM_AUTH_SECRET` (at least 32 random characters) and the installation key, `CORE_PLATFORM_MASTER_KEY` or
  `CORE_PLATFORM_MASTER_KEY_FILE` ([security.md](security.md)). The starter's console refuses to start without them
  in production. Create the key once with `core-platform trust init`, keep it in your secret store apart from the
  database, and give every console instance and every CLI run the same one.
- **Protecting the installation**: after the first deploy's migrations, run `core-platform trust upgrade` once, with
  the key. A production console refuses to start until the installation is protected.
- **The state folder**: mount a volume that outlasts the container at `/var/lib/core-platform`
  (`CORE_PLATFORM_STATE_DIR`), one per console instance. The console keeps there what it has seen of the database,
  and refuses to start in production when it can't write it ([security.md](security.md), section 5).
- **Email**: replace `consoleMailer()` with `sesMailer()` ([directory.md](directory.md)). In production,
  `consoleMailer()` refuses to send unless `CORE_PLATFORM_ALLOW_CONSOLE_MAILER=1`, which only the starter's
  `compose.yaml` sets.
- **The backend** needs `CORE_PLATFORM_BASE_URL`, and `CORE_PLATFORM_JWKS_URL` when it reaches the console at another
  address. `PORT` defaults to 8080.

## 6. How core-platform tests the starter

Each release updates the starter's three pins in the release commit, so `examples/product` on `main` always uses the
latest version. `pnpm ci:local --only=release` rehearses a release against local registries. It copies the starter out
of the rehearsal, points it at those registries with a `compose.override.yaml` and an `.npmrc`, and runs
`docker compose up --wait` cold and then warm. It checks that every one-off task exited 0 in order and that the cold
start took under 10 minutes. It then signs in as the seeded admin, opens the Notes module in the demo App, and calls the
backend with a short-lived token.
