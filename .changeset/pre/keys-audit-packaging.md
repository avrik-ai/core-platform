---
"@avrik-ai/core-platform": minor
---

Add service accounts and API keys, the audit log screen and export, a described REST API with a typed client, and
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
