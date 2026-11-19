# Example product

The starting point for a product repo built on [core-platform](https://github.com/avrik-ai/core-platform): a product
console with one module, a small Go backend, and a compose file that runs everything with one command. Copy this
folder to start a product. [docs/products.md](../../docs/products.md) covers it in full.

## Run it

```bash
cp .env.example .env    # optional
docker compose up
```

This builds the console and backend images, then runs, in order, each after the previous one exits 0:

1. **db**: Postgres, on `localhost:5432`.
2. **platform-migrate**: `pnpm exec core-platform migrate`, the platform's migrations from the pinned package.
3. **product-migrate**: the product's own schema (`console/modules/notes/migrations`).
4. **seed**: `core-platform seed`, the demo org, App and admin user.
5. **product-seed**: `console/seed.ts`, which turns the notes module on in the demo App, makes the admin its Owner,
   sets the development password and adds sample notes.
6. **console** on <http://localhost:3000> and **backend** on <http://localhost:8080>.

Sign in as `admin@example.com` with the development password `core-platform-dev`, then open
<http://localhost:3000/demo-app/notes/notes>. The starter is a single-org installation, the default, so addresses
carry no org; set `directory.orgs.mode` to `"multi"` for `/{org}/…` addresses ([docs/directory.md](../../docs/directory.md)).
Seed data is for development only.

The backend accepts the console's short-lived tokens:

```bash
curl -s -c cookies -H 'content-type: application/json' -H 'origin: http://localhost:3000' \
  -d '{"email":"admin@example.com","password":"core-platform-dev"}' http://localhost:3000/api/auth/sign-in/email
token=$(curl -s -b cookies -X POST -H 'content-type: application/json' -H 'origin: http://localhost:3000' \
  -d '{"appId":"019a0000-0000-7000-8000-000000000002"}' \
  http://localhost:3000/api/core-platform/v1/auth/token | node -p 'JSON.parse(require("fs").readFileSync(0)).token')
curl -s -H "authorization: Bearer $token" http://localhost:8080/api/whoami
```

`docker compose down --volumes` removes the database.

## The version pin

`CORE_PLATFORM_VERSION` in `.env.example` is the core-platform version this product uses. `console/package.json` and
`backend/go.mod` pin the same version, and the image builds fail when they differ. Change all three together
([docs/products.md](../../docs/products.md#upgrading)), and commit the lockfiles they produce.

## Live editing

```bash
docker compose up --wait && docker compose stop console
cd console && pnpm install && pnpm dev
```

## Files

| Path | What it is |
| --- | --- |
| `console/console.ts` | The console: brand, landing page and modules ([docs/console.md](../../docs/console.md)) |
| `console/app/`, `proxy.ts`, `instrumentation.ts` | One-line files re-exporting what `createConsole` returns |
| `console/modules/notes/` | The product's module, with its own schema and migrations. Replace it with yours |
| `console/seed.ts` | Development data, using the package's exports and the `core-platform` CLI |
| `console/settings.ts` | Settings from the environment, with development defaults |
| `console/Dockerfile` | One image for the console and the one-off tasks |
| `backend/` | A Go service verifying tokens with `github.com/avrik-ai/core-platform/go/auth` |
| `compose.yaml` | The one command |
