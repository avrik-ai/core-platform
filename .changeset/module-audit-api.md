---
"@avrik-ai/core-platform": minor
---

Modules record their own audit events.

- Declare the events a module records with `events` in `defineModuleAuthorization`, namespaced like its actions
  (`insights:query:run`).
- Record them in the console with `access.audit.record({ action, resource, details })`. Module pages, dashboards and
  Admin pages, and `consoleAccess({ module })`, bind it to the calling module. The call resolves once the event is
  written, and rejects with `EventRefusedError` or `AuditWriteError`.
- Go backends record them with `(*authz.Authorizer).RecordEvent`, and Python backends with
  `Authorizer.record_event` and `record_event_async`. Events are spooled and delivered with decision records, to the
  new `POST /api/core-platform/v1/authz/events`.
- Details are at most 16 KB. Field names that look like secrets, and values in a credential format, are refused.
- The audit log has a new kind, `module_event`, shown as "Module event". Listings with no kind filter include it, so
  existing API clients will see this value. Records gain `module`, filters and the CLI gain `module`, and export gains
  a last column, `Module`.
- The bundle gains `events`, and its ETag now changes when the console's declarations change. `AUDIT_KINDS` is
  unchanged; the new `AUDIT_RECORD_KINDS` lists all four kinds.
