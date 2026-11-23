---
"@avrik-ai/core-platform": minor
---

Add authorization to `@avrik-ai/core-platform/server` and its screens to `@avrik-ai/core-platform/platform`.

- `createCorePlatformAuthz(auth, { modules })` decides who can see and do what with Cedar, on the server only.
  `requireAccess()`, `getAccess()` and `authorizeRequest()` protect pages, server actions and route handlers, and a
  denial is the same not-found answer as a missing resource. `access.filter()`, `appsAllowing()` and
  `paginateAuthorized()` check list pages in one batch, and `access.capabilities()` feeds `AccessProvider`, `useAccess`,
  `Can` and `Gate` in client components, which only ever see yes-or-no decisions.
- Modules declare actions and resource types with `defineModuleAuthorization()`, and get Owner, Admin, Editor and
  Viewer roles. The platform adds its `platform:*` actions and the Org Owner, Org Admin, Security Admin, User Admin,
  Cloud Admin, Auditor and App Admin roles. `authz.syncBuiltIns()` writes them, as a deploy step after migrating.
- Custom roles are made of permission sets: Allow and Deny rules with scopes and attribute, tag and creator
  conditions. Guardrails deny across the org or chosen Apps, with exemptions only an Org Owner can grant. Deny always
  wins, admins can only grant what they hold, and no change can lock an org out. Every save is versioned, with
  rollback.
- Every decision is audited with the rules that decided it: one record per check, and one per batch or capability
  map. A decision whose record can't be written is a deny.
- Server functions for the screens and the directory: `listRoles`, `getRole`, `createRole`, `copyRole`, `updateRole`,
  `removeRole`, `listAssignments`, `assignRole`, `unassignRole`, `listPermissionSets`, `getPermissionSet`,
  `previewPermissionSet`, `savePermissionSet`, `rollbackPermissionSet`, `removePermissionSet`, `simulate` and
  `effectivePermissions`. `authorizationMatrix()` lists the cases each module's tests must cover.
- Four screens: `RolesScreen`, `PermissionSetsScreen` (the visual permission builder, with a plain-language summary
  and impact before saving), `PolicySimulatorScreen` and `EffectivePermissionsScreen`. None of them shows Cedar.
- `createCorePlatformAuthz` adds routes under `auth.apiHandler`, so mount that handler from the module that creates
  the authz object: `export const { GET, POST, PUT, PATCH, DELETE } = authz.auth.apiHandler`.
- `@cedar-policy/cedar-wasm` is an optional peer dependency, at exactly 4.14.0, needed only for authorization. Add it
  to `serverExternalPackages` in `next.config`. Products that only use authentication don't need it.
- `core-platform authz` assigns and lists roles as the installation, prints generated Cedar, and manages backend
  credentials. `core-platform seed` makes the seeded admin Org Owner of the demo org.
- Backends: the Go module adds the `authz` package, which decides locally from per-org bundles fetched with a backend
  credential and spools every decision durably before posting it, and moves to Go 1.26. `docs/examples/authorize.py`
  does the same in Python with cedarpy.
- `./db` adds `permission_set_versions`, `role_permission_sets`, `authz_versions` and `backend_credentials`, and new
  columns on `roles` and `policies`. `ROLE_SCOPES` gains `app_only`, the scope of roles such as App Admin that can only
  be assigned for one App; code that switches over every scope needs a case for it. All migrations are additive.
- `docs/authz.md` covers setup, the builder, the CLI and backends.
