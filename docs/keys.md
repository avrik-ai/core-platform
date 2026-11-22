# Service accounts and API keys

How agents, integrations and pipelines get their own credentials. This builds on [authentication](auth.md) (key
format, short-lived tokens) and [authorization](authz.md) (roles):

- **Managing every service account** needs `platform:apikey:manage` for the whole org (Org Owner, Org Admin).
- **An App's service accounts** can also be managed with `platform:apikey:manage` in that App. The built-in App Admin
  role has it.

Every refusal is not found, except giving a key more access than you hold, which is `escalation`.

## 1. Setting up

Consoles get it from `createConsole` ([console.md](console.md)), which serves Admin › Organization › Service accounts
and API keys at `/admin/org/service-accounts` (`/{org}/admin/org/service-accounts` in a multi-org console). Other
products create the object next to the directory ([directory.md](directory.md)):

```ts
import { createCorePlatformKeys } from "@avrik-ai/core-platform/server";

export const keys = createCorePlatformKeys(directory, { paths: { serviceAccounts: "/admin/service-accounts" } });
```

Mount `ServiceAccountsScreen` from `@avrik-ai/core-platform/platform` at that path; emails link to it. The routes join
`auth.apiHandler` under `/api/core-platform/v1/service-accounts` ([api.md](api.md)).

## 2. Service accounts

- **Belongs to**: the whole org, or one App, chosen when it's created and never changed. An App's service account
  gets roles and keys only in that App, whoever manages it; the database refuses anything else.
- **Roles**: given like people's, through role assignments ([authz.md](authz.md)), with the same rule that you can't
  give access you don't hold. A new service account has no roles.
- **Disabling** stops all its keys from the next request. **Enabling** restores the ones that haven't expired or been
  revoked. **Removing** revokes its keys and removes its roles; audit records keep its name.
- **Limits**: 500 service accounts per org.

## 3. Keys

- **Format**: `acp_<8>_<32>`, sent as `Authorization: Bearer acp_…`. Only a SHA-256 is stored, and the full key is
  shown once, when it's created or rotated.
- **Expiry**: 30, 90 (default), 180 or 365 days. Keys never last longer than a year. Keys created without an expiry
  by earlier versions keep it. To find them:

  ```sql
  select id, name, created_at from core_platform.api_keys
  where service_account_id is not null and expires_at is null and revoked_at is null;
  ```

- **Limits**: 10 keys that haven't expired or been revoked per service account. Rotating doesn't count against it.
- **Escalation**: creating or rotating a key is refused when the service account holds access you don't, so managing
  keys can't be used to gain access.
- **Rotating** creates a key with the same name, App and lifetime, and keeps the old one working for an overlap you
  choose: none, 1 hour, 1 day (default) or 7 days. A key that's already in an overlap can't be rotated again; revoke
  the old one to end the overlap early.
- **Revoking** stops the key from the next request.
- **Status**: active, expiring (within 7 days), overlap, expired, revoked, or unusable (its App was removed).
- **Last use** is updated at most once a minute, so it's approximate.

### Short-lived tokens

Tokens exchanged for a key (`POST /api/core-platform/v1/auth/token`) carry the key's id in the `cid` claim. The
console refuses them once the key is revoked or expired, or its service account is disabled or removed. Backends that
verify tokens themselves accept them until they expire, at most 15 minutes later.

### Request limit

Each service account key may make 600 requests a minute to the console and the API, counting requests made with
tokens exchanged for it. More are refused with `429 { "error": "rate_limited", "retryAfter": n }` and a
`Retry-After` header, before authorization. The key's row shows how many were refused in the last 24 hours. The
window is a fixed minute on the database's clock, so the limit holds across instances, and a burst across a minute
boundary can briefly reach twice the limit.

Product route handlers that call `authenticateRequest` themselves can get a `RateLimitedError`. Answer it with
`error.response()`.

## 4. Expiry warnings

Schedule `checkExpiringKeys` daily, as for cloud account checks ([cloud.md](cloud.md)). It emails the people who may
manage each key, once, 7 days before it expires, and cleans up old request-limit records:

```ts
import { checkExpiringKeys } from "@avrik-ai/core-platform/server";

export async function GET(request: Request) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return new Response(null, { status: 401 });
  return Response.json(await checkExpiringKeys(cp.keys));
}
```

It answers `{ warned, failed, cleaned }`, and handles up to 500 keys a run (`{ limit }`, at most 5,000). Keys in a
rotation overlap aren't warned about. The list marks expiring keys whether or not the check runs. A check that stops
after claiming a key's warning, before sending it, leaves it to the next check more than 30 minutes later.

## 5. The CLI

Operators with database access can manage keys without the console. Each change is recorded with the operator as
the actor. Each command takes `--database-url`, which defaults to `DATABASE_URL`.

```bash
core-platform keys sa list --org acme [--app sales]
core-platform keys sa create --org acme --name "Deploy pipeline" [--app sales] [--description "…"]
core-platform keys create --org acme --service-account "Deploy pipeline" --name ci --days 90
core-platform keys rotate --org acme --id <key id> --overlap 1d
core-platform keys revoke --org acme --id <key id>
```

`--service-account` takes a name or an id, `--days` is 30, 90, 180 or 365, and `--overlap` is `none`, `1h`, `1d` or
`7d`. A created or rotated key is printed once only.

## 6. Audit

Changes are recorded as `platform:serviceaccount:created|updated|disabled|enabled|removed` and
`platform:auth:api-key-created|rotated|revoked|expiry-warned|email-failed`, with no key material. Requests made with
a key name the service account as the actor, with the key's name and prefix in `details.key`. See [audit.md](audit.md).
