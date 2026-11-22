# The versioned API

Every console serves the platform's REST API at `/api/core-platform/v1`, for CLIs, agents, MCP servers, scripts and
other non-UI clients. A console built with `createConsole` serves it already; other products mount `auth.apiHandler`
([auth.md](auth.md)).

## 1. The description

- `GET /api/core-platform/v1/openapi.json` answers the console's own OpenAPI 3.1 document, without a credential.
- The same document is committed as [`src/api/openapi.json`](../src/api/openapi.json) and attached to each release.
- It's generated from the route table: every route declares its summary, how callers authenticate, and Zod schemas for
  its parameters, body and responses ([`src/server/api/describe.ts`](../src/server/api/describe.ts)).
  `pnpm api:generate` rewrites it and the typed client's types, and `pnpm check` fails when they're stale.
- A test proves the served routes and the described routes are the same set, and every route test checks its
  responses against the description (`tests/db/api/`).

The routes are grouped by tag:

| Tag | Paths | Guide |
| --- | --- | --- |
| `auth` | `/auth/token`, `/auth/jwks` | [auth.md](auth.md) |
| `authz` | `/authz/…`: roles, permission sets, assignments, decisions and backend bundles | [authz.md](authz.md) |
| `directory` | `/orgs`, `/org/…`, `/apps/…`, `/invitations/…`, `/me/…`, `/images/…` | [directory.md](directory.md) |
| `service-accounts` | `/service-accounts/…` | [keys.md](keys.md) |
| `audit` | `/audit/…`: records, export and retention | [audit.md](audit.md) |
| `cloud` | `/cloud/…` | [cloud.md](cloud.md) |
| `license` | `/license/…` | [licensing.md](licensing.md) |
| `security` | `/org/tenant` | |
| `api` | `/openapi.json` | |

## 2. Rules every route follows

- **Authentication**: a session cookie, `Authorization: Bearer acp_…` (a service account key or personal token), or a
  short-lived token from `POST /auth/token`. A few routes take no credential: `/openapi.json`, `/auth/jwks`,
  `GET /invitations/{token}` and the signed `/images/{id}` links. The backend routes (`GET /authz/bundles/{orgId}`,
  `POST /authz/decisions`, `POST /authz/events`) take an installation's backend credential, `acb_…`
  ([authz.md](authz.md)). Unauthenticated requests get `401`.
- **The org**: a key, personal token or short-lived token acts in its own org. A session request acts in the org named
  by the `x-core-platform-org` header, else the session's last-used org.
- **Origin**: a change (any method but `GET` and `HEAD`) made with a session cookie and no `Authorization` header must
  come from the console's own origin or a `trustedOrigins` entry. Otherwise it's `403 forbidden_origin`.
- **Errors**: `{ "error": "<code>", "message": "…" }`, with details such as `problems`, `fields`, `missing`, `code` or
  `retryAfter`. Unknown paths are `404 not_found` and wrong methods `405 method_not_allowed`, in the same shape.
- **Not found**: an authorization denial on a resource is `404`, the same as a missing one.
- **Paging**: lists take `?cursor=&limit=` (default 25, at most 100) and answer `{ "items": [...], "next": "…" | null }`.
  Cursors are opaque: pass back the `next` value you got.
- **Caching**: answers are `Cache-Control: no-store` unless a route says otherwise.
- **Limits**: a service account key may make 600 requests a minute ([keys.md](keys.md)). Over it, the answer is
  `429 rate_limited` with `retryAfter` and a `Retry-After` header.

The error codes and their statuses:

| Status | Codes |
| --- | --- |
| 401 | `unauthenticated` |
| 403 | `forbidden_origin`, `sso_required`, `escalation` |
| 404 | `not_found` |
| 405 | `method_not_allowed` |
| 409 | `stale`, `taken`, `managed`, `lockout`, `provider_not_configured` |
| 422 | `invalid`, `connect_failed`, `export_too_large` |
| 429 | `rate_limited`, `limit` |
| 500 | `internal` |
| 503 | `unavailable` |

## 3. The typed client

`@avrik-ai/core-platform/api` has no React and no server-only code, so it runs anywhere with `fetch`: Node, Bun, Deno
and edge runtimes.

```ts
import { createCorePlatformClient, exchangeToken } from "@avrik-ai/core-platform/api";

const cp = createCorePlatformClient({ baseUrl: "https://console.example.com", token: process.env.AVRIK_KEY });

const { data, error } = await cp.GET("/apps", { params: { query: { limit: 50 } } });
if (error) throw new Error(`${error.error}: ${error.message}`);

const short = await exchangeToken({ baseUrl: "https://console.example.com", token: process.env.AVRIK_KEY!, appId });
```

The client is [openapi-fetch](https://openapi-ts.dev/openapi-fetch/) typed with the document's `paths`. HTTP errors
come back as `{ error }` rather than throwing; network errors throw. The token is sent only to `baseUrl`. `getToken`
replaces `token` when the token changes, such as a short-lived one you refresh. `fetch` replaces the global `fetch`.

`exchangeToken` answers `{ token, expiresAt }`, and throws with the API's message when the exchange is refused. The
package also exports the document's `paths` and `components` types, `ErrorBody`, `Page<T>` and `API_PREFIX`.

## 4. Versioning

The API is part of the platform's public contract. Minor versions only add to it; anything that changes or removes
part of it ships in a major version. `pnpm ci:local` compares the document with `main`'s using
[oasdiff](https://github.com/oasdiff/oasdiff), and fails on a breaking change, such as a removed field, a narrowed
value or a new required input, unless the pending changeset is major
([`scripts/check-openapi.ts`](../scripts/check-openapi.ts)). Record a change's version impact with `pnpm changeset`
([CONTRIBUTING.md](../CONTRIBUTING.md)).
