---
"@avrik-ai/core-platform": minor
---

Give extensions their services: `connect(services)` on `defineExtension`, with the database, authorization, sign-in
requirements, provisioning, first sign-in memberships, audit records for declared actions, and secrets encrypted with a
key derived from the auth secret; `extensionServices` builds the same for one-off commands. An extension Admin item's
`unlicensed` may choose per org. `./server` now also exports `errorResponse`, `SignInRequirementError` and the route,
auth and resource types extensions use.

`./db` now also exports `corePlatformMigrationStatus`, so an extension's migrate command can refuse to run before
core-platform's migrations.

Extension routes now refuse a change made with a session cookie from another site (`forbidden_origin`), as platform
routes do.

`cp.licensing.grant` now accepts an extension's licensed feature, as license keys already did.
