# The audit log

How admins and auditors read, filter and export the audit log, and how long records are kept. The log holds
authorization decisions ([authz.md](authz.md)), admin changes, sign-ins and modules' own events.

- **The whole org's records** need `platform:audit:read` for the org: Org Owner, Org Admin, Security Admin, Auditor.
- **One App's records** need it in that App. App Admins have it for their Apps, and see only records for those Apps;
  records with no App, such as org-wide role changes, never appear to them.

Every refusal is not found.

## 1. Setting up

Consoles get it from `createConsole`, which serves Admin › Security › Audit log and exposes the object as `cp.audit`.
Other products create the object next to the directory and mount `AuditLogScreen` from
`@avrik-ai/core-platform/platform`:

```ts
import { createCorePlatformAudit } from "@avrik-ai/core-platform/server";

export const audit = createCorePlatformAudit(directory);
```

## 2. Reading

`GET /api/core-platform/v1/audit` and `listAuditRecords(access, filters, page)`:

- **Filters**: `from` and `to` (ISO times, `to` exclusive; the default is the last 7 days), `kind` (`authorization`,
  `admin_change`, `authentication`, `module_event`), the actor (`actorType`, `actorId`), `action`, `resourceType` and
  `resourceId`, `decision` (`allow` or `deny`), `app`, `source` and `module`. They combine.
- **List pages**: a checked list page is recorded as one record holding each item's decision. A resource or decision
  filter also finds those records by their items.
- **Paging**: newest first, `{ items, next }`.
- **Detail**: `GET /audit/{id}` names the role, permission set and rule behind a decision, as they were then, never
  policy text. Admin changes show before and after, with secrets, tokens, keys and passwords removed.
- **Removed people and Apps** keep the labels they had when the record was written.
- **Scheduled deletion**: Org Owners can still read and export an org's records while its deletion is pending, by
  passing `?org=<id>`; the console's session no longer has it as the current org.

`getAuditRecord`, `exportAuditRecords` and `getAuditRetention` are the server functions behind the other routes.

## 3. Exporting

`GET /audit/export` with the same filters answers a CSV (UTF-8 with a BOM, times in UTC), with the count in
`X-Record-Count`:

- At most 1,000,000 records; more is `422 export_too_large`, with a message to narrow the date range.
- Values a spreadsheet would run as formulas, such as `=1+1`, are written as text.
- Every export is itself recorded, with its filters and row count, before the file streams. An export whose record
  can't be written is refused.
- The file covers records from before the export started, so its rows match its count.
- **AWS Lambda**: hosts without response streaming buffer the whole file, up to their payload limit. Export narrower
  ranges there, or use the CLI.

The columns are Time (UTC), Kind, Actor type, Actor, Action, Resource type, Resource ID, App, Decision, Determining
rules, Source, Details and Module.

## 4. Retention

Records are kept forever unless a period is set:

- **Each org** chooses 1, 2, 3 or 7 years on Admin › General Settings › General (`auditRetentionDays` in
  `updateOrgSettings`: 365, 730, 1095 or 2555, or `null` for forever), with `platform:settings:manage`.
  `GET /audit/retention` reads it.
- **Installation-level records** (no org) use the operator's setting:
  `core-platform audit retention set --installation --days 730`.
- **Removal** happens when `applyAuditRetention(cp.audit)` runs. Schedule it daily, like `checkExpiringKeys`
  ([keys.md](keys.md)), or run `core-platform audit retention run`. A shorter period takes effect at the next run.
- **The database's own rule**: audit records can't be changed, and can be deleted only by the retention process and
  only when they're more than a year old, whatever the setting or caller.
- Every run that removes records writes `platform:audit:retention-applied` with the count and range, and every run
  writes one installation-level record so the next run can be shown.

## 5. Module events

Modules record their own events ([authz.md](authz.md), "Recording module events"), with the kind `module_event`
("Module event"), beside the platform's decisions, admin changes and sign-ins:

- **Listed with every record** by default, in the screen, `GET /audit`, the CLI and export. Records have a `module`
  field, `{ id, label }`, which is null for other kinds.
- **Filters**: `kind=module_event`, and `module=<id>` for one module's events. `module` matches module events only;
  find a module's decisions with `action`. They combine with every other filter. The screen offers Module events in
  Kind, and a Module select when a module declares events.
- **Detail**: the module, the event's label as declared (or the action as recorded, when the module is no longer in
  the console), the actor, the App, the resource, the source and the details, with secret-named fields removed.
- **Actor and source**: in the console, the person or API key's service account, and `console`. From a backend, the
  caller, or the `system` actor labelled with the backend credential's name when it acted on its own; the source is
  the credential's name.
- **Export** adds a last column, `Module`, so the earlier columns keep their places.
- **Retention and append-only** apply to them as to every record.
- **Volume**: one event per item on a 100-item page is 100 records. A module that wants one record per page puts the
  items in one event's details, within 16 KB.

## 6. The CLI

Installation operators read and export any org's records, or installation-level ones, with direct database access:

```bash
core-platform audit list --org acme --decision deny --from 2026-11-01T00:00:00Z [--json]
core-platform audit list --org acme --kind module_event --module notes
core-platform audit export --installation --out installation.csv
core-platform audit retention set --org acme --days 1095
core-platform audit retention run [--limit <n>]
```

- `list` and `export` take `--org <slug>` or `--installation`, and the same filters as the API: `--from`, `--to`,
  `--kind`, `--actor-type`, `--actor-id`, `--action`, `--resource-type`, `--resource-id`, `--decision`, `--app`,
  `--source` and `--module`. `list` also takes `--limit <n>`.
- `retention set` takes `--days` as 365, 730, 1095, 2555 or `forever`.
- `--org` also finds removed orgs, so their history stays readable.
- Each command takes `--database-url <url>`, which defaults to `DATABASE_URL`. Times are UTC, and the default range is
  the last 7 days. From this repository, run them as `pnpm core-platform audit …`.

## 7. Performance

With 1 million records, the first page answers in well under a second for any one filter, including `module` and
`module` with `action`, and under two seconds for several; `pnpm test:perf tests/db/audit/performance.test.ts`
measures it. Exporting 100,000 records takes a few seconds, and `tests/db/audit/export.test.ts` holds it under 30.
Very large installations should create the list-page index concurrently before upgrading; see
[database.md](database.md).
