# @avrik-ai/core-platform

## 0.3.0

### Minor Changes

- 5a7c2ca: The console's copy of each SCIM directory is now sealed, like the platform's other records that grant access. A
  person, group or group membership written, changed, removed or put back with SQL makes nobody a member and puts nobody on
  a team, and raises a tamper alert. Extensions can seal a table per value of a column with the new `keyed` scope, and read
  every record under a state key, checked together, with `trust.state()`. `core-platform trust verify` and `trust repair`
  accept those keys, such as `scim-group:<id>`.
  
  Upgrading: run `core-platform migrate`. On a protected installation whose SCIM tables already hold records, then run
  `core-platform trust upgrade` once, which seals them as they are; a production console doesn't start until then. While
  those tables are empty, the console seals them as it starts.

## 0.2.0

### Minor Changes

- b8b759a: core-platform is now open source under the Apache License, Version 2.0, in place of the Business Source License 1.1. Anyone
  can use it in production, whatever their size, with no commercial license. This covers the npm package, the Go modules,
  the Python package and the container image, from this version on. Versions 0.1.0 and 0.1.1 stay under the license they
  were published with. `LICENSING.md` explains the terms.
- 82533d2: Single sign-on with OIDC and SAML, and SCIM provisioning of people and teams, are now part of core-platform, with no
  license key. Add them to a console with `identityProviders()` from the new `@avrik-ai/core-platform/identity`, which needs
  `@better-auth/sso` and `@better-auth/scim`. Both are optional: a console without the extension offers neither, and
  `CORE_PLATFORM_SSO=off` and `CORE_PLATFORM_SCIM=off` turn each off in an installation. The console warns when it starts if
  something still depends on a feature that's off, and `core-platform scim release` ends SCIM for an org without anyone
  losing access. `core-platform scim reconcile` brings an org back in line with its directory. Run `core-platform migrate`
  for the new tables. `docs/identity-providers.md` has the guide.

## 0.1.1

### Patch Changes

- 62a5f8d: The licensor and copyright holder is ModelX AI, Inc., which offers core-platform under its Avrik AI brand. The
  license, the notices and the package and Python metadata name it, in place of "Avrik AI, Inc.", which 0.1.0's tags
  named. `pnpm release` pushes the `vX.Y.Z` tag on its own, so GitHub starts the release workflow; it starts none for a
  push of more than three tags, which is why 0.1.0 was never published to npm or PyPI.
  
  `THIRD_PARTY_NOTICES.md` now lists the packages bundled into the `core-platform` command (`dist/cli.mjs`) with their
  license texts and notices, which travel with their code, and credits shadcn/ui for the components in
  `src/ui/components/`.
- 1c2c47a: The Go key-service modules (`go/keyservice/awskms`, `gcpkms` and `azurekv`) carry the license. Each is published as
  its own Go module, whose download holds only its own folder, so they shipped without it. `check:licenses` fails when
  a published module's `LICENSE` differs from the repository's. The license's Licensed Work names the Go modules, and
  the package description says what core-platform is.
  
  Two error messages no longer end with an internal requirement reference: `createCorePlatformAuth`'s refusal of an
  `http` `baseURL` outside local development, and `AuditWriteError`'s.
- 1c2c47a: Production use is free for organizations with under US$5,000,000 in annual recurring revenue (ARR) and under
  US$5,000,000 in total funding, up from US$1,000,000 in revenue and in funding. An organization with ARR of
  US$5,000,000 or more, or total funding of US$5,000,000 or more, needs a commercial license for production use. ARR is
  the most recent full month's recurring revenue multiplied by twelve. `LICENSE` and `LICENSING.md`, with its examples,
  say so.

## 0.1.0

### Minor Changes

- d4ba087: Security: rollback detection no longer rests on each instance's own disk alone. The console writes **heads**, signed
  records of every group's change counter and every audit scope's latest segment, at start and every five minutes: to
  the log as `core-platform.head` JSON lines, to the file `CORE_PLATFORM_ANCHOR_FILE` names, and to a product's own
  `trust.anchor` function. A console that starts with an anchor file reads it before serving, so an instance with an
  empty disk still refuses a database put back from an older copy. `core-platform trust verify`, run with
  `CORE_PLATFORM_ANCHOR_FILE` set to heads saved from anywhere, checks a database against them, and
  `trust accept-restore` starts them again (docs/security.md, section 5).
- 1fcc662: Security: audit records are authenticated as they're written. Each record the platform writes carries a mark, an
  HMAC under the installation key over its fields. Before, the audit chain covered whatever was in the table a minute
  later, so a record added with SQL was chained as genuine: a forged `tamper-resolved` record cleared the console's
  tamper notice, and a forged retention record excused removing records over a year old.
  
  - The chain takes only records with a valid mark. One without is left out and raises a tamper alert.
  - The tamper notice and `audit verify` read resolutions and retention runs only from records the platform wrote.
  - The console verifies the audit chain's recent segments every hour, and raises an alert for a problem. Before, the
    chain was checked only when an operator ran `core-platform audit verify`.
  
  Run `core-platform migrate`: it adds the `mac` column to `audit_log`. Records from before the upgrade have no mark and
  are kept as they are. Finish a rolling upgrade within 15 minutes of the first upgraded console starting: after that,
  a record written by an instance still on the earlier version is reported as not the platform's.
- 0862088: Security: sign-in and reset answers no longer show by their timing whether an address is registered.
  
  - A removed or suspended person's sign-in does the work of a password check before it's refused.
  - Reset and verification emails are sent after the response. A mail failure is logged instead of failing the request.
    On a platform that stops work once the response is sent, pass the new `background` auth option, such as
    `waitUntil`.
  - The reference console and its image read `CORE_PLATFORM_IP_HEADERS` and `CORE_PLATFORM_TRUSTED_PROXIES`
    (`ipAddressFromEnvironment`), so per-source limits can use the address the proxy in front reports.
  - An extension's sign-in provider can't set or switch off the rate limit of any path core-platform or Better Auth
    serves, such as the provider callbacks and backend tokens; before, only the password and email paths were refused.
    Its request hooks get copies of the request's body and query.
- 1cadb18: Backends' secrets can be held wrapped by a cloud key service (docs/authz.md, "Wrapped secrets"):
  `core-platform trust backend add --key-service <service> --key <key>` prints them wrapped, bound to the backend, and
  `trust backend secrets <name>` prints them again, for a rotation or another key service. Go backends unwrap them with
  `trust.EnvSecretsWith` and the modules `go/keyservice/awskms`, `gcpkms` and `azurekv`; Vault Transit is built in.
  Python's `trust.env_secrets()` unwraps them with the extras `aws`, `gcp` and `azure`. Backends unwrap at startup,
  straight from the key service, and never receive the installation key.
- b89d47a: Permission rules can carry conditions with no extension and no license (docs/authz.md): an attribute is one of some
  values, a tag is one of some values, or only resources the person created. They compile to the same Cedar as before,
  so stored rules and the Go and Python authorizers are unchanged. A stored condition that no longer fits its resource
  type now fails closed. Extensions can no longer add condition kinds: `RuleKind` and `defineExtension({ ruleKinds })`
  are gone, and an extension that declares them is refused.
- eeb97e9: Security: console pages are served with a Content-Security-Policy. Each request gets a nonce; a page runs only the
  console's own scripts, loads styles, images and fonts from the console, sends requests only to it, and can't be framed
  or post a form to another site. Script that reaches a page some other way no longer runs.
  
  This changes what a product's pages may do in the browser. A module that calls another origin from the browser,
  loads a script or an image from one, or frames one, must name it in `createConsole({ contentSecurityPolicy: {
  connectSrc, scriptSrc, imgSrc, fontSrc, styleSrc, frameSrc, formAction } })`. A script a module adds itself takes the
  request's nonce, from the `x-nonce` request header. `contentSecurityPolicy: false` sends no policy, for a product
  that sets its own (docs/console.md).
- b03c93a: Security: a sealed extension table can declare a `schemaFingerprint`, the fingerprint of its triggers, rules, row
  policies and column defaults as its migrations make them. While the table differs, the platform seals nothing written
  to it, and a production console refuses to start. Before, only the platform's own schema was checked, so a trigger
  added to an extension's sealed table could rewrite a record as the platform wrote it, and have it sealed.
  `sealedTableFingerprint` computes the value, for an extension's own test.
- e7b1bcb: Security: an extension's sealed tables can join an installation that's already protected. The extension's migrate
  command calls the new `sealExtensionTables`, which seals the records each table holds, counts them in their
  statements and records the table in the new `sealed_extension_tables`. From then on a record of that table with no
  valid seal is never sealed as it is. `trust verify`, `repair` and `rotate` check these tables without loading the
  extension, from the columns the record holds. A production console refuses to start while a declared table isn't
  under seal, and the platform writes nothing to one. A sealed table can name the property that holds its org with
  `orgProperty`. Run `core-platform migrate` for the new table.
- fea2d81: Moving between a key file and a cloud key service, either way (docs/security.md, section 7): `core-platform trust wrap
  --database-url <url>` also prints every registered backend's bundle keys wrapped for the new key, and
  `trust unwrap --out <file>` writes the installation key plain again. Nothing in the database changes.
- 82bbee6: The installation key can be held wrapped by AWS KMS, Google Cloud KMS, Azure Key Vault or HashiCorp Vault Transit
  (docs/security.md, "Keys in a cloud key service"). `core-platform trust init --key-service <service> --key <key>`
  creates a key already wrapped, and `trust wrap` wraps an existing one. The wrapped value goes in the usual key setting
  and names its key service, so nothing else is configured. The console and the CLI unwrap it once at startup, retrying
  for 30 seconds, and nothing in the database changes. Each key service's SDK is an optional peer dependency;
  Vault Transit needs none. `trust status` shows the key source, and `trust init --version` creates later versions for
  rotation.
- 19a9089: Sign in with LinkedIn (docs/auth.md), using its OpenID Connect sign-in, with `CORE_PLATFORM_LINKEDIN_CLIENT_ID` and
  `_SECRET`. The sign-in screens have a button for it.
- 00935e4: Breaking (before 1.0): core-platform no longer carries license public keys. Each product passes its own, and the
  console verifies license keys with those.
  
  - **Console**: `createConsole({ licensing: { publicKeys } })` takes the product's JWK set of Ed25519 public keys.
    Without it, no license key verifies, and paid modules are licensed only by billing grants.
  - **Extensions**: an extension declares `licensing: { feature, publicKeys }` in `defineExtension`. The extension
    certificate and the `certificate` field are gone: a product chooses its extensions by passing them to
    `createConsole`. `ExtensionCertificate` is no longer exported.
  - **`verifyLicense`** accepts the keys the console trusts, and takes `publicKeys` in a process without a console.
  - **Go and Python**: `licensing.Options.Keys` and `verify(..., keys=)` take the product's keys. `licensing.AvrikKeys()`
    and `AVRIK_KEYS` are removed, with the embedded `keys.json`.
  - **CLI**: `core-platform license` and `core-platform org` read the product's keys from
    `CORE_PLATFORM_LICENSE_PUBLIC_KEYS`, the same JWK set as JSON.
  - **Releases**: `pnpm check:license-keys` is removed; a release no longer needs a key.
  
  `docs/licensing.md` section 4 shows how to generate a product's key pair and pass its public key.
- 667e32f: Security: a module can declare a resource attribute `required: true`. A check on that resource type that leaves the
  attribute out is denied, in the console and in Go and Python backends, and thrown as an `AuthzUsageError` outside
  production. Before, calling code that left out `attributes` got past every Deny rule with a condition on them, such as
  "deny where Environment is Production". The bundle backends read gains `requiredAttributes`, present only when a
  module declares one. Tags have no such switch: pass a resource's tags on every check.
- c55b924: Security: audit records past their retention period are removed by a database function,
  `core_platform.remove_expired_audit`, that runs as the role that owns the tables and keeps to each org's stored
  period. Before, any role could set `core_platform.audit_retention` and delete every record over a year old.
  
  Run `core-platform migrate`. If the console connects as a role that doesn't own the tables, grant it the function, or
  the daily retention run fails and removes nothing:
  
  ```sql
  GRANT EXECUTE ON FUNCTION core_platform.remove_expired_audit(uuid, timestamptz, integer) TO core_platform_console;
  ```
  
  `docs/database.md` now says which triggers stand aside on a setting any role can set, and that seals, not those
  triggers, are the protection.
- f2a0393: Security: an old installation key version can be retired from sealing. After a rotation the old version has to stay
  in the keyring, for the audit log's earlier segments and for passwords, and until now any version in the keyring was
  accepted for access records too: someone who had learned the old key could still seal a record with it.
  `CORE_PLATFORM_SEAL_MIN_VERSION` (or `trust: { minSealVersion }`) sets the lowest version whose seals and signed
  statements are accepted. `core-platform trust status` says when no access record is left below the current version
  and names the value to set.
- 82bbee6: `withSealedSql(pool, run)` from `@avrik-ai/core-platform/server` runs SQL against core-platform's tables in one
  transaction and seals what it writes with the installation key, for test fixtures and data fixes by an operator who
  holds the key (docs/security.md, "Writing with SQL").
- ff5d02e: Each installation chooses its sign-in methods (docs/auth.md, "Sign-in methods"): `signIn: { methods }` in code, or
  `CORE_PLATFORM_SIGN_IN_METHODS` and each provider's `CORE_PLATFORM_<PROVIDER>_*` settings, read with
  `signInFromEnvironment()`, as the reference console does. Email and password can be turned off: the password routes
  then answer "not found" and the screens offer only the providers. A chosen provider missing its credentials, an unknown
  method or no method at all refuses startup in one line. `getSignInMethods(auth)` lists what's on.
- c148637: The audit log shows whether it was altered (docs/security.md).
  
  - Every 15 seconds, one console instance closes a segment per org over the records at least a minute old: each record's
    checksum, keyed with the installation key, and a chain value over the segment before. Each instance remembers the
    latest segment it has seen.
  - `core-platform audit verify` reports a record edited, removed (unless retention removed it), or written outside
    the chain, a segment changed, and the newest segments removed.
  - `core-platform trust upgrade` chains the records written before protection.
- 5c9ba9c: Backends authorize from the database, with no path to the console (docs/authz.md, "Backends and the database").
  
  - The console publishes, every few seconds, a manifest signed with the installation's publishing key, each org's
    bundle encrypted with the bundle read key and signed, and the token keys signed. The manifest expires after five
    minutes (`createConsole({ trust: { publishExpirySeconds } })`), so a backend never acts on an old copy for long.
  - `core-platform trust backend add|list|revoke` registers backends. Each gets its own signing key, shown once, and
    reports decision records and module events in signed, linked batches through `audit_inbox`, which the console
    collects. A forged, replayed or out-of-order batch raises a tamper alert and adds nothing.
  - Go: `authz.NewDatabaseSource` with `trust.EnvSecrets()`, `authz.Options{Source}` and
    `auth.VerifierOptions{KeySource}`. Python: `DatabaseSource`, `Authorizer(source=…)`, `Verifier(key_source=…)` and
    `avrik_core_platform.trust`. Both read the database through a `core_platform_backend` role that can read only the
    published tables and add to the inbox (docs/database.md, section 4).
  - The HTTP path with a backend credential still works for now.
- 907836c: Extensions can seal their own access records (docs/security.md, docs/editions.md): `defineExtension({ sealedTables })`
  declares them, `sealedTableTriggersSql()` writes the triggers for the extension's own migration, and
  `services.trust.verifies()` checks a row before the extension relies on it. A key provider passed as
  `createConsole({ trust: { keys } })` is asked once, at startup.
- f0984be: Platform records are sealed against changes made directly in the database (docs/security.md).
  
  - Every record that grants, shapes or restricts access carries a keyed seal, and each group of records has a signed
    statement, so a record changed, inserted, deleted or put back with SQL no longer verifies.
  - The keys come from an installation key held outside the database: `CORE_PLATFORM_MASTER_KEY` or
    `CORE_PLATFORM_MASTER_KEY_FILE`, created with `core-platform trust init`. Outside production a development key is
    created automatically. `createConsole()` takes `trust: { keys }` for a key provider of your own.
  - A protected installation refuses SQL that changes a sealed record unless the platform made it. Fix data with the
    operator commands instead.
  - `core-platform trust upgrade` protects an existing installation once; `core-platform seed` protects a new one. A
    production console refuses to start until the installation is protected, or with a key that isn't its own.
  - `core-platform trust status` and `core-platform trust public` report the protection and print the root public value.
- 5960bf1: `core-platform trust rotate` moves the installation to a new key version (docs/security.md): add the new key to every
  keyring, keeping the old one, then run it. Each group's records and its statement move together, so everything keeps
  working while it runs; passwords move at their owners' next sign-in, and a record that doesn't verify stays where it
  is. `core-platform trust status` shows how many records each version still seals.
- c655d01: A copy of the database reveals no passwords or policies (docs/security.md).
  
  - Passwords are run through a keyed hash under the installation key before scrypt, so a copy of the database can't
    test any password, even a common one. A password stored before this upgrade keeps working until 90 days after
    `core-platform trust upgrade`, and its owner's next sign-in stores it in the keyed form; after the deadline only a
    password reset helps. `core-platform trust status` counts the ones left.
  - Policy text is stored encrypted, bound to its own record, so a copy shows none of it and a policy copied to another
    record doesn't decrypt there. `core-platform trust upgrade` encrypts policies stored before, on an installation
    that's already protected too.
- 24f57ef: Deleted, restored and rolled-back records are caught (docs/security.md).
  
  - A person's records must be the current ones of their group: an earlier password put back with SQL, seal and all,
    doesn't sign in, and the group refuses sign-in until it's repaired.
  - Each console instance remembers, on its own disk, the change counters it has seen (`seen.json` in
    `CORE_PLATFORM_STATE_DIR`, by default the key file's folder). A database put back from an older copy is refused until
    the operator runs `core-platform trust accept-restore --by <name> --yes`.
  - An org whose records don't verify shows a locked screen on every page, naming the operator's command, instead of
    "not found".
  - `core-platform trust repair <state key> --by <name> --remove|--accept --yes` deletes or accepts the records that
    fail, signs the group again, and records the repair and the resolved alerts in the audit log.
- f0984be: Records that don't verify grant nothing (docs/security.md).
  
  - Authorization is decided from records whose seals verify. A group of records that no longer matches its signed
    statement, or whose permission sets, policies, sign-in requirements or org record fail, grants nothing until it's
    repaired; a membership, service account, team or App that fails counts as disabled.
  - Sessions are sealed. A session, the person it names and their sign-in accounts must verify before anyone signs in
    and on every request, and so must password reset and sign-in state records. Sessions from before this upgrade stop
    working, so people sign in again.
  - API keys, personal tokens, the records they depend on and the token-signing keys must verify; only verified keys
    are published at `/auth/jwks`.
  - Every failure is recorded as a `platform:trust:tamper-detected` audit record and a `core-platform.tamper` log line,
    at most once an hour each. People who may read the org's audit log see a notice in the console, and
    `POST /api/core-platform/v1/audit/tamper/acknowledge` resolves the alerts once the org's records verify again.
  - `core-platform trust verify` reports every record that fails.
  - Before it seals anything, the platform checks that the `core_platform` schema's triggers, rules, row policies,
    defaults and functions are its migrations' own, and that the session finds Postgres's functions first. After an
    upgrade, consoles still on the older version refuse changes until they're replaced.
  - An installation stays protected: its record of protection and of its key versions can't be cleared, a console that
    has seen it protected keeps treating it so, and `core-platform trust upgrade` won't seal records that changed since
    the platform wrote them unless given `--accept-changes`, and never once the installation was protected.
  - A group whose signed statement was removed isn't signed again by the next change, and backend credentials must
    verify too.
- 2613a54: Add authentication to `@avrik-ai/core-platform/server` and its screens to `@avrik-ai/core-platform/platform`.
  
  - `createCorePlatformAuth()` signs people in with an email and password, Google, GitHub or Microsoft, or their
    organization's SAML or OIDC single sign-on. Mount `auth.handler` at `/api/auth` and `auth.apiHandler` at
    `/api/core-platform/v1`.
  - `requireSession()`, `authenticateRequest()` and `unauthenticated()` check who is calling on every request. Sessions
    end after 8 idle hours or 24 hours, and removing a person, membership or org ends access on the next request.
  - People can belong to several orgs and switch between them (`switchOrg()`), without the organization plugin.
  - Service account keys, personal API tokens, and 15-minute EdDSA tokens with a published key set, for services, CLIs,
    agents and MCP servers. The new Go module `github.com/avrik-ai/core-platform/go` verifies the tokens.
  - SCIM 2.0 provisioning maps an identity provider's users and groups to members and teams.
  - `core-platform sso`, `core-platform scim` and `core-platform auth token` let installation operators configure SSO,
    SCIM and personal tokens until the admin screens arrive with authorization.
  - Seven screens: `SignInScreen`, `SignUpScreen`, `VerifyEmailScreen`, `ForgotPasswordScreen`, `ResetPasswordScreen`,
    `ChooseOrgScreen` and `NoOrgScreen`. The package stylesheet now also scans `./platform`.
  - `better-auth`, `@better-auth/sso` and `@better-auth/scim` are optional peer dependencies, needed only for `./server`.
  - `./db` adds the authentication, SSO and SCIM tables, `users.email_verified` and `users.image`,
    `org_members.last_sso_at` and `last_used_at`, and personal tokens in `api_keys`. `AUDIT_KINDS` gains
    `authentication`. All of these are additive migrations.
  - `docs/auth.md` covers setup, SSO and SCIM with the CLI, and verifying tokens in Go and Python.
- 2613a54: Add authorization to `@avrik-ai/core-platform/server` and its screens to `@avrik-ai/core-platform/platform`.
  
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
- 2613a54: The package is published as `@avrik-ai/core-platform`, under Avrik's npm scope, instead of `@avrik/core-platform`.
  Imports change from `@avrik/core-platform/...` to `@avrik-ai/core-platform/...`.
- 2613a54: core-platform is now under the Business Source License 1.1 instead of Apache-2.0. Non-production use stays free for
  everyone, and production use is free for organizations under US$1M in annual revenue and under US$1M in funding;
  larger organizations need a commercial license for production use. Each version becomes Apache-2.0 four years after
  it's published. LICENSING.md explains the terms.
- 2613a54: Add cloud accounts to `@avrik-ai/core-platform/server` and their screens to `@avrik-ai/core-platform/platform`.
  
  - **Setting up**: `createCorePlatformCloud(directory, { providers })` registers the `/cloud` routes on
    `auth.apiHandler`; create it in the same module as the authz and directory objects.
    - **Providers**: `awsProvider({ principalArn, templates? })` reaches customers' accounts with the installation's
      own AWS identity. `simulatedAwsProvider()` covers development and tests, and refuses production builds unless
      `CORE_PLATFORM_ALLOW_SIMULATED_CLOUD=1`.
    - **Optional peers**: `@aws-sdk/client-sts`, `-iam` and `-s3`, loaded on first use.
  - **Connecting**: each connection gets its own external ID and a generated CloudFormation template creating one role.
    - The admin pastes the role ARN. The platform assumes the role, confirms the account and checks the role's
      permissions with IAM's policy simulator.
    - One-click quick-create links need `templates`, an S3 location.
    - No credential is stored.
  - **Checking**: tests (at most 10 a minute), product uses, and `checkCloudAccounts(cloud)`, which products run daily
    from their scheduler, keep each account's status. Cloud admins get one email when an account fails and one when it
    recovers.
  - **Using accounts**:
    - `cloudAccess(access, { accountId, action })` returns 15-minute AWS credentials (at most 1 hour) for a module action
      on an account available in the current App.
    - Allowed regions are enforced with a session policy, and `SourceIdentity` names the caller.
    - `usableCloudAccounts()` and `CloudAccountSelect` list accounts for pickers.
    - Every request is one audit record.
    - `go/cloudaccess` and `docs/examples/cloud_access.py` do the same from Go and Python backends.
  - **Modules**: a module declares its own cloud account resource type and names it in `AppModule.cloud`, with the AWS
    permissions its role must grant.
  - **Permissions**: managing cloud accounts needs `platform:cloudaccount:manage` for the whole org. The built-in App
    Admin role gains `platform:cloudaccount:read` for its Apps.
  - **Screens**: `CloudAccountsScreen` (list, connect, details, test, edit, disconnect, reconnect), `CloudSetupScreen`
    and `CloudAccountSelect`.
  - **Database**: `./db` adds `cloud_connections`, `cloud_account_apps` and `cloud_account_checks`, and new columns on
    `cloud_accounts` and `orgs`. All migrations are additive.
    - **Deprecation**: `cloud_accounts.app_id` is deprecated. Feature 006 writes NULL and reads `scope` and
      `cloud_account_apps`; the migration copied existing values there.
  - **Docs**: `docs/cloud.md` covers setup, modules, scheduled checks and products' use.
- 2613a54: Add the module system and the console shell. Any product becomes a console by giving its brand, a
  landing page and one or more modules.
  
  - `defineModule()` in `./platform` declares a module's navigation, pages, dashboard, Admin pages and App settings tab
    on top of the platform's authorization and Apps. `createConsole()` and `consoleAccess()` in
    `./server` wire authentication, authorization and the directory for the product, and give it a root layout, the
    shell layout, the page, not-found, metadata, the API handlers, the proxy and a startup hook. A product's files are
    `console.ts` and a handful of one-line route files (`docs/console.md`).
  - Every console address is `/{org}/{app}/{module}/...`. Each page is checked three ways before it loads: the org's
    entitlement, the App's enabled modules, and the person's permission. A denial is not found; a paid module that's on
    but not entitled shows "not included".
  - The shell, after the upstream template: `ConsoleSidebar` with the org and App switchers, the modules' navigation, and
    the Settings and Admin menus from the design doc's Navigation table, hiding what the person can't use;
    `ConsoleHeader`, `Breadcrumbs`, `CommandPalette` (⌘K or ⌘J), `ThemeToggle`, `HomeTabs`, `SwitchingOrg`,
    `ModuleNotIncludedScreen`, `ConsoleError` and `ConsoleContextProvider`. `AccessProvider` takes the modules' states,
    and `Gate` says why a module's control is off.
  - The Org tenant and Single sign-on and SCIM screens, with their server functions and routes under
    `/api/core-platform/v1/org`: domains and their verification, SSO connections with a connection test, requiring SSO
    for a domain, and SCIM tokens. Each change and its audit record are written in one transaction, and changes that
    would lock people out are refused with `lockout`.
  - `defineBrand()` gains `tagline`, `favicon`, `fonts`, `email` (sender name, footer and button color), `links` (docs,
    support, terms and privacy), `orgCustomization` and `backgrounds`. The brand reaches every platform screen, the
    sign-in pages and the emails. With `orgCustomization`, the shell shows the org's logo, and org admins can
    set an accent color, which must contrast with the light theme (`OrgSettingsScreen` gains a `customization` prop).
  - `ModuleAuthorization.license` marks a paid module. The authorization bundle gains optional `paidModules` and
    `entitlements` (format 1, additive), and the Go module applies them with the same rule.
  - Every session route answers `409 { code: "org-changed" }` when the `x-core-platform-org` header names another org
    than the session's, so a tab left open in one org can't act on another.
  - `./db` adds `orgs.accent_color` with its check, and a trigger that rebuilds the authorization bundle when
    entitlements change. Both are additive.
  - `createConsole()` takes the cloud accounts as `cloud`, and then serves Admin › Cloud Settings with
    `CloudAccountsScreen` and `CloudSetupScreen`. Without it the group is hidden. `createCorePlatformCloud()`'s
    `paths.accounts` may contain `{org}`, which status emails replace with the org's slug.
  - `docker compose up` now runs the reference console on port 3000, next to the playground on 3001.
  
  **Upgrading**: a paid module's actions (a module whose App module declares `license: { required: true }`) are now
  refused unless the org holds an unexpired entitlement for it. Add entitlements for the orgs that use paid modules
  before upgrading. Free modules are unaffected.
- 2613a54: Add orgs, users, teams and Apps to `@avrik-ai/core-platform/server` and their screens to `@avrik-ai/core-platform/platform`.
  
  - `createCorePlatformDirectory(authz, { modules, orgs })` registers the directory's routes on `auth.apiHandler`.
    Create it in the same module as the authz object, and mount `directory.auth.apiHandler`.
  - **Members**: invitations by email with roles, re-checked when they're accepted against what the inviter may grant
    then; single-use links valid for 7 days; suspend, reactivate, remove and leave. New members get no default roles. An
    invitation also lets the invited address sign up when self sign-up is off.
  - **Apps**: create with modules (the creator becomes App Admin), the General and Members tabs, App-level invitations,
    and people search for App Admins.
  - **Modules**: `defineAppModule()` declares a module's license need and its App settings tab with a Zod schema. A
    module's actions are now denied, as not found, in Apps where the module is off, in the console and in backends.
    **Upgrade step**: turn modules on in existing Apps with `core-platform apps enable-module --module <id> --all-orgs
    --all-apps`.
  - **Teams**: create, rename and delete teams, change their members, and give them roles. Identity-provider teams and
    members are read-only, except their roles.
  - **Orgs**: settings and logo, making another member Org Owner, scheduled deletion that any Org Owner can cancel for 30
    days, and creating orgs from the console when the installation allows it (`orgs.allowCreation`, off by default).
  - **Switching**: `OrgSwitcher`, `AppSwitcher`, `homeFor()`, `requireApp()` and `NoAccessScreen`. When the current org
    stops being reachable, the choose-org and no-org screens say why (`?notice=org-unavailable`).
  - **Settings**: Profile, Preferences, Account security, Personal API tokens (with rotation), My access and
    Organization.
  - Pictures and logos are stored by the platform and served through signed links that expire. `imageUrlFor()` turns a
    stored reference into a link.
  - `sesMailer()` sends email through Amazon SES; `@aws-sdk/client-sesv2` is an optional peer.
  - Screens: `MembersScreen`, `TeamsScreen`, `AppsScreen`, `AppSettingsScreen`, `OrgSettingsScreen`, `CreateOrgScreen`,
    `OrgDeletionScreen`, `InvitationScreen`, `NoAccessScreen` and the six Settings screens. `DataTable` gains an optional
    `hideSearch` prop.
  - `./db` adds `invitations` and `images`, and new columns on `orgs`, `users` and `org_members`. Role assignments are now
    unique per org, which fixes a person being unable to hold a built-in role, such as Org Owner, in two orgs. All
    migrations are additive.
  - Feature 004's bundle gains `appModules`, and `go/authz` and `docs/examples/authorize.py` apply the same rule.
  - CLI: `core-platform org create`, `org restore`, `org housekeeping` and `apps enable-module`.
  - `docs/directory.md` covers setup, the screens and the CLI.
- 2613a54: Editions and extension points. Consoles take `extensions` beside `modules`: build-time packages admitted
  only with a certificate signed by Avrik's keys, which can add sign-in providers, directory provisioning, permission
  rule kinds, Admin pages, dashboards and API routes. Sign-in requirements now live in core-platform, keep refusing
  password sign-in for their domains when no extension provides them, and an operator can list and lift them with
  `core-platform signin requirements`. Enterprise SSO, domain verification, SCIM provisioning and the attribute, tag
  and creator conditions leave core-platform before its first release; existing data is kept for the enterprise edition
  to adopt.
- 2613a54: `@avrik-ai/core-platform/server` exports the extension API ([docs/editions.md](../docs/editions.md)): `defineExtension`,
  `ExtensionDeclarationError`, `ProvisioningError`, `cedarString` for rule kinds that compile conditions, and the types
  of extensions, sign-in providers, rule kinds, Admin items and the provisioning API.
- 2613a54: Give extensions `services.auth.handler`, the console's Better Auth handler for requests under `/api/auth`, so an
  extension route can serve a plugin's endpoints at another address, hooks and rate limits included. It's null in
  one-off commands.
- 2613a54: Let an extension's sign-in provider set Better Auth's rate limits for its own paths with `rateLimits`, or turn them
  off with `false` where it limits requests itself. `defineExtension` refuses rules for the paths core-platform limits.
- 2613a54: Give extensions their services: `connect(services)` on `defineExtension`, with the database, authorization, sign-in
  requirements, provisioning, first sign-in memberships, audit records for declared actions, and secrets encrypted with a
  key derived from the auth secret; `extensionServices` builds the same for one-off commands. An extension Admin item's
  `unlicensed` may choose per org. `./server` now also exports `errorResponse`, `SignInRequirementError` and the route,
  auth and resource types extensions use.
  
  `./db` now also exports `corePlatformMigrationStatus`, so an extension's migrate command can refuse to run before
  core-platform's migrations.
  
  Extension routes now refuse a change made with a session cookie from another site (`forbidden_origin`), as platform
  routes do.
  
  `cp.licensing.grant` now accepts an extension's licensed feature, as license keys already did.
- 2613a54: Add `@avrik-ai/core-platform/extensions`: `defineExtension`, `extensionServices`, their errors and types, and the
  provisioning API's types, without the console. An extension's one-off commands, such as its migrate command, can bundle
  it on its own, with no React, Next.js or screens. `./server` still exports the same.
- 2613a54: Initial release of the design system: 63 components, theme tokens with light and dark modes, product branding, and data table, chart, KPI and date-range widgets.
- 2613a54: Add service accounts and API keys, the audit log screen and export, a described REST API with a typed client, and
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
- 2613a54: Add licensing and paid module enablement.
  
  - **License keys**: Ed25519-signed JWTs (`typ: avrik-license+jwt`), verified offline against Avrik's public keys,
    which the package carries. An Org Owner adds the org's key on Admin › General Settings › License and modules;
    operators install an installation-wide key with `core-platform license install`. Keys are verified again whenever
    the authorization snapshot is built, so a test-signed key never counts on a production build.
  - **`verifyLicense(key, { module, orgId?, installationId?, now?, testKeys? })`** in `./server`, and
    `licensing.Verify(token, licensing.Options{...})` in the new Go package `github.com/avrik-ai/core-platform/go/licensing`,
    let a paid module check its own license. They give the same answer for every case in the shared fixtures.
    `licenseKeysFor(access)` and Go's `Authorizer.LicenseKeys(ctx, orgID)` return the keys covering an org.
  - **Stages**: active, expiring (30 days before the end), grace (14 days by default), read-only (30 days by default:
    only reading actions) and locked, computed from the dates at decision time. No stage deletes or changes data, and
    renewing restores everything at once.
  - **Seats and App limits** on paid modules: Org Owners assign seats on License and modules, and turning a paid module
    on past its App limit is refused with `limit` (`code: "app-limit"`). Seats never refuse invitations, roles or team changes, and a
    seat goes with its holder's membership. Free modules and platform features are never limited.
  - **Billing grants**: `cp.licensing.grant()`, `revoke()` and `list()` for a billing system's own code, and
    `core-platform entitlements grant|revoke|list` for operators. Grants are repeatable upserts, independent of keys.
  - **Notices**: `cp.licensing.sendNotices()`, run daily, emails Org Owners 30, 7 and 1 day before the end and when grace,
    read-only and locked begin, once each, in the console's brand. Org Owners see notices in the shell.
  - **Screens**: `LicenseScreen`, `ModuleUnavailableScreen` (variants `upgrade`, `renew`, `no-seat` and `over-limit`;
    `ModuleNotIncludedScreen` stays as a deprecated alias), `ReadOnlyNotice` and `LicenseNotices`. `AccessProvider`'s
    module states gain `not-licensed`, `locked`, `read-only`, `no-seat` and `over-limit`; `not-entitled` is still
    accepted. Settings › Organization shows the plan and each paid module's stage.
  - **Declarations**: `defineModule({ upgrade: { text, href, label } })` for paid modules, and `defineBrand`'s
    `links.sales`. `createConsole({ licensing: { keys: false } })` for hosted installs that take licenses from billing.
  - **Authorization bundle** (format 1, additive): `actions[].level`, `licensing`, `licenseKeys` and
    `invalidLicenseKeys`. The gate in TypeScript, Go and Python adds the reasons `module-read-only`, `module-no-seat` and
    `module-over-limit`, and Go and Python now record the reason in decision records.
  - **`./db`**: the tables `installation`, `licenses`, `module_seats` and `license_notices`, the columns
    `entitlements.grace_days`, `entitlements.read_only_days` and `apps.modules_enabled_at`, and the check
    `entitlements_limits_shape`. Migration `0018_licensing` is additive.
  - Licensing refusals use the existing error codes, with `code` naming them: `limit` (429) with
    `code: "seat-limit"` or `"app-limit"`, and `managed` (409) with `code: "module-read-only"` or `"keys-disabled"`. A
    refused key is `invalid` with `reason`. No error code is added, so the API document stays additive.
  
  **Upgrade notes**:
  
  - Entitlements with an end date now get 14 days of grace and 30 days read-only before they lock, instead of being cut
    off at once. Set `grace_days` and `read_only_days` to 0 on a grant to keep the old behavior.
  - The bundle's `entitlements[module]` now holds the read-only start instead of the end date. It still means "refuse
    after this", so Go and Python services built before this release keep full use through grace and refuse from
    read-only on, which is stricter, never looser.
  - No production license key verifies until a maintainer adds Avrik's first public key from `platform-ops`; the
    release check `pnpm check:license-keys` refuses a non-prerelease version until then (docs/licensing.md).
- 2613a54: Modules record their own audit events.
  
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
- 2613a54: Add the platform's data model and migrations to `@avrik-ai/core-platform/db`.
  
  - Fifteen tables in the Postgres schema `core_platform`: users, orgs, org memberships, teams, team memberships, Apps,
    entitlements, cloud accounts, roles, policies, service accounts, role assignments, API keys, the audit log and the
    module registry. Integrity rules are enforced by the database itself.
  - `migrateCorePlatform(db)` and `core-platform migrate`, with a lock against concurrent runs and a check that refuses
    to run against a database migrated by a newer version. `core-platform migrate status` reports pending migrations.
  - `core-platform seed`, for development only, adds a demo org, App and admin user.
  - `drizzle-orm` and `pg` are optional peer dependencies, needed only for `./db`.
  - `docs/database.md` covers product setup, deploy order, read-only access for backend services and AWS Lambda.
- 2613a54: Add the Python SDK, `avrik-core-platform` on PyPI, released with the same version as the npm package and the Go
  module ([docs/python.md](../docs/python.md)).
  
  - **Tokens**: `Verifier` checks the console's short-lived tokens offline, with a key cache that survives console
    outages and verifies rotated keys at once. `ServiceTokens` exchanges a service account key for a short-lived token.
  - **Authorization**: `Authorizer` decides locally from each org's bundle with the console's answers, including the
    checks the console makes before deciding and the paid module gates. It refreshes bundles in the background, never
    waits on a slow console while a bundle is under a minute old, and fails closed.
  - **Decision records**: every decision is written to a durable spool before the check returns and delivered to the
    audit log, with Go's file format, so Go and Python processes can share a folder. Records the console refuses are
    set aside; the spool's limit makes checks deny rather than go unaudited.
  - **Cloud access and licensing**: `CloudAccess` gets a connected account's short-lived credentials; `licensing.verify`
    checks a paid module's license keys offline.
  - **Integrations**: FastAPI dependencies and exception handlers (401 and 404 in the platform's error shape), gRPC
    interceptors for sync and async servers (`UNAUTHENTICATED` and `NOT_FOUND`), and OpenTelemetry metrics.
  - **Parity**: the SDK's tests run the shared token, authorization and license fixtures, and drive it against a
    console on real Postgres.
  - **CI and releases**: a `python` job in `pnpm ci:local` on Python 3.12 and 3.13; the preflight needs uv 0.13.0. The
    release builds every artifact before publishing any, publishes the Python package to PyPI with `UV_PUBLISH_TOKEN`,
    and its rehearsal installs it from a local index and runs a smoke check against the image's console.
  - **License allow-list**: moved to `scripts/license-allow-list.json`, shared by the npm and Python checks.
  - **Removed**: the copyable examples `docs/examples/authorize.py`, `verify_token.py` and `cloud_access.py`; the SDK
    replaces them.
- 2613a54: License an extension's rule kinds with its feature: without the license for changes, the permission builder keeps and
  removes their conditions but refuses adding or changing one, in saves and rollbacks, with `module-not-entitled` or
  `module-read-only`.
- 2613a54: Single-org and multi-org installations. `directory.orgs.mode` (or `CORE_PLATFORM_ORG_MODE`) chooses the mode, and
  single-org is the default. A single-org installation never shows its org: addresses carry no org, there's no org
  selector, chooser or create-org screen, and Admin reads as the installation's settings. Start refuses a single-org
  installation with more than one org and shows a setup page while it has none. The mode is recorded in the new
  `core_platform.installation` table, which the operator CLI reads; `core-platform status` reports it.
  
  In a multi-org installation the address alone chooses the org. A page renders the org in its address, and requests
  from it name their org with `x-core-platform-org`, which now selects the org instead of refusing with `org_changed`,
  so two tabs act in two orgs. `/` and sign-in land in the last-used org. `useConsoleFetch()` from `./platform` sends the
  header for extension and product screens.
  
  The console no longer has an org selector: its sidebar has no `OrgSwitcher`, its search lists no orgs, and it serves no
  `/choose-org` page or switch step. `OrgSwitcher` and `ChooseOrgScreen` remain for apps built without the console shell.
  Removed: `SwitchingOrg` and the `org_changed` error.
  
  Org-level changes are Org Admin and Org Owner only: Org Admin can now manage the license, and Security Admin no longer
  holds `platform:auth:manage`.

### Patch Changes

- ccc4889: Security: reading the audit log of an org scheduled for deletion, with `?org=`, now needs a session, as cancelling the
  deletion does. Before, a personal token or short-lived token made for another org, or limited to one App, was accepted
  there when its owner was an Org Owner of the scheduled org (docs/audit.md).
- 1a0f558: `core-platform trust backend revoke` now says what it doesn't do: a revoked backend can no longer report, but it can
  still read what the console publishes, because every backend reads with the same bundle key. `docs/authz.md` says to
  rotate the installation key, or remove the backend's database access, when its secrets may have leaked.
- 171e8a0: Security: request bodies are read with a limit, counted as the bytes arrive: 1 MB for JSON, 512 KB for an uploaded
  image, 16 MB for a backend's batch. Before, a JSON body of any size was read into memory, and an upload's limit
  relied on the `content-length` header, which a sender can leave out or misstate.
- 70a6e7b: A production console warns once at start when it connects to the database as a superuser or as the role that owns the
  platform's tables, and `core-platform trust status` says the same. Such a role can turn off the triggers that guard
  platform records, so anything that can run SQL through the console's connection can too. `docs/database.md`, section
  8, has the roles to create.
- 67143e0: Security: only an active member who holds Org Owner, directly or through a team that still exists, can see or cancel
  an org's scheduled deletion. Before, a suspended owner, or a member of a removed team that had held Org Owner, could
  cancel it against the active owners' decision (docs/directory.md).
- 786b918: Deployment hardening:
  
  - A production console that uses `corePlatformPoolOptions` warns once at start when `DATABASE_URL` names a full host
    name with no `sslmode`, since the connection then isn't encrypted. `docs/database.md` says how to encrypt it.
  - `core-platform migrate` and `migrate status` warn while the schema `core_platform_handover` exists. It holds single
    sign-on and provisioning tables from before those features left core-platform, with connection secrets and token
    hashes, and nothing manages it until an extension adopts them or you drop it.
  - The image's and the product starter's base images are named by digest as well as tag.
  - `docs/console.md` says the reference console and its image can't send email, and are for trying the platform out.
- 8dc791b: Security: after a set of policies fails to parse, the engine no longer gives the next set a slot another set still
  uses. Before, that other set's checks could run against the wrong policies, for example ones without its Deny rules,
  until it left the cache. No way to make stored policies fail to parse is known; this closes it in case one appears.
- ffb5da7: Security: giving out a role that a guardrail exempts now needs `platform:guardrail:exempt`, as changing the guardrail's
  exemptions does. It applies to assigning the role, inviting with it, adding people to a team that holds it, and
  creating a key for a service account that holds it. Before, anyone who could assign roles and held the role's own
  access could assign an exempt role, to themselves included, and so get past the guardrail (docs/authz.md).
- d325371: Security: the Go authorizer ignores an `AppID` given with a `platform::Org` resource, and the Go and Python authorizers
  place a `platform::App` in itself whatever `AppID` was given, as the console does. Before, a Go backend that passed an
  App with the org let roles assigned only in that App decide an org-level action that the console would deny.
- 5b6fc92: Security: the check that an admin grants only access they hold now covers every combination of a rule's condition
  values, up to 2,000, and refuses a rule with more. Before, only the first 64 combinations were checked, so a rule with
  enough condition values could grant access the admin didn't hold (docs/authz.md, section 3).
- 2a98c3c: The license names its licensor, Avrik AI, Inc., and the package and Python metadata name the maintainer and
  contributors, who are also listed in `CONTRIBUTORS.md`. `THIRD_PARTY_NOTICES.md` now gives the package's license as
  the Business Source License 1.1, not Apache-2.0. `LICENSING.md` gives the address for commercial licenses. The docs
  no longer describe a published container image; platforms without a container run migrations with
  `pnpm exec core-platform migrate`.
- 9947d98: Security: taking a Deny rule away is now checked as granting what it withheld. An admin can unassign or remove a role
  with Deny rules, take such a permission set out of a role, rewrite or remove the set, or remove someone from a team
  that holds it, only where they could grant the same access themselves. Before, an admin held back by a Deny could
  unassign their own Deny role (docs/authz.md, section 3).
- c15fc92: Security: the compose files publish the console, playground and example backend on this machine only (`127.0.0.1`),
  not on every network interface: the stack signs in a seeded admin with a published password. The product starter's
  ignore files now cover the development installation key folder, so it can't be committed or copied into its image.
- 76f5fe1: Security: when a database query fails, the log gets the database's error code, constraint and first line, and no longer
  the statement and the values bound to it. Those values could be email addresses, session tokens and hashes, readable
  by anyone with access to the logs.
- 1786606: Security: an admin can suspend or remove a member only when they could grant that member's administrative access
  themselves. A User Admin can no longer suspend or remove an Org Owner, Org Admin or Security Admin; roles for a
  product's modules don't count, so ordinary members are managed as before. Before, `platform:user:manage` alone was
  enough to suspend every owner but the last (docs/directory.md).
- 3bb0fab: Security: an installation with recorded key versions is treated as protected even when its record of protection was
  cleared in the database, so a process that starts afterwards, such as an operator's command, still checks every seal
  and statement. And a production console no longer starts when it can't check the installation's protection, for
  example because the database is down: before, it logged the failure and served without the check (docs/security.md).
- 2e0f9e3: Security: a console's own record of what it has seen of the database, kept in its state folder, now counts as
  evidence that the installation was protected. Someone with owner access to the database could remove every trace of
  protection there, recorded key versions included, so that `core-platform trust upgrade` treated it as a new
  installation and sealed whatever was there. On an instance that has run against the installation, the upgrade now
  refuses as it does when only the record of protection is cleared (docs/security.md, section 1).
- 50fb49c: Security: a provider makes no account from an email address it hasn't verified. Before, the account was made and
  waited for the address to be verified, already linked to the provider identity of whoever started it, so someone
  could register a victim's address with a provider, sign in once, and gain the account when the victim later verified
  the address. The person is now told to verify the address with the provider or sign up another way. Microsoft says an
  address is verified only when the token carries `email_verified`, `verified_primary_email` or
  `verified_secondary_email` (docs/auth.md).
- ff5d02e: With self sign-up off, a social provider creates an account only for an email it verified that has a pending
  invitation, whatever the sign-in asks for: asking to sign up (`requestSignUp`) no longer gets past it. Invited people
  can join through a provider, which a passwordless installation needs.
- d09ebbd: Security: an extension's provisioning can no longer end the membership of an org's last Org Owner: `endMember` refuses
  it with a `ProvisioningError`, as the console refuses removing them. Before, a provisioning connection could delete
  the last owner's membership and roles, leaving nobody able to manage the org (docs/directory.md).
- f7641e9: Security: the Python SDK's signing-key refresh survives any error from its key source. Before, when keys were read
  from the database, one database error ended the refresh thread for good, so a signing key removed from the published
  set stayed trusted in that process until it restarted. And until the first key set loads, the SDK fetches at most
  once every 10 seconds, not once per request, so unauthenticated requests can't tie up every worker while the console
  is unreachable (docs/python.md).
- e7b16da: Security: a production console refuses the installation key and the auth secrets published in core-platform's own
  compose files and examples, which anyone can read. Before, a deployment copied from them with one value missed ran on
  a key anyone could use to forge sealed records. The compose files set `CORE_PLATFORM_ALLOW_DEVELOPMENT_SECRETS=1`,
  which accepts them for a local demonstration (docs/security.md).
- adeb714: Security: `rememberMe` in a sign-in request is ignored. A client that sent `rememberMe: false` got a session that the
  idle limit couldn't measure: with `session.maxHours` under 24 it never timed out for inactivity. Every session now
  slides with activity, as the idle limit expects (docs/auth.md).
- 89f665c: Security: `core-platform trust repair` accepts only the repaired state key's counter. Before, it replaced this
  instance's counters for every state key with the database's, so repairing one key also accepted any other that had
  been put back from an older copy, with no `accept-restore` and no record of it (docs/security.md, section 5).
- 0263a7b: Resetting a password through the emailed link lifts the address's sign-in lock. Before, ten wrong guesses by anyone
  locked the address for 15 minutes, and its owner stayed locked out even after resetting.
- d7a91be: Fix: a password reset whose new password is refused, as too short, too long or too common, no longer uses up the
  reset link. Before, the link was spent before the password was checked, so the person had to ask for a new one.
- 8401f6b: Security: the console's proxy also sets `Strict-Transport-Security` on requests that came over https,
  `Cross-Origin-Opener-Policy: same-origin` and a `Permissions-Policy` that turns off device features the console
  doesn't use. The example consoles no longer send `X-Powered-By` (docs/console.md).
- 5f3f30b: Security: the sign-in screens follow a sign-in provider's address only when it is an http or https address, or a path
  on this site. An address from an extension's sign-in provider that was something else, such as a `javascript:` address,
  would have run on the console's own site, and a link with `?sso=` started it without a click.
- a8f93d4: The Go and Python authorizers apply an extension action's license gate as the console does: changing what a licensed
  feature set up needs the license, and reading or removing it doesn't. Before, the backends didn't read the bundle's
  `extensionActions` and gated these actions as an ordinary module's.
- 8816507: Security: the sealing trigger records only what the platform itself wrote. Before, a trigger, a column default or a
  rule that someone added to a table outside `core_platform` could write an access record during one of the platform's
  changes, and the platform sealed it as its own. Now a write to a sealed table made by a trigger or function outside
  `core_platform` is refused, and nothing is sealed while a table outside `core_platform` has a rewrite rule. A foreign
  key's own action and the platform's trigger functions work as before. The refusal names an extension's table by its
  own schema. Run `core-platform migrate`; this adds a platform migration that replaces the trigger function.
- 1cadb18: A session made in the same transaction as its person's records, as single sign-on does when it signs someone in for
  the first time, is no longer refused: the identity check reads through that transaction and accepts the records it
  wrote, which are sealed when it commits. Records written outside it must still verify.
- 152432c: Security: the Go and Python authorizers deliver only leftover spool files their own user's processes left. A file
  another user owns, one that others can write, or a symbolic link is left alone and logged. Before, any matching file
  in the spool folder, by default the system's temporary one, was delivered as the backend's own audit records.
- 8008893: Security: signing in through an extension's provider, such as single sign-on, no longer brings back someone whose
  membership ended. Before, a person an admin removed, who left, or whose directory deactivated them became a member
  again at their next sign-in, because the identity provider still let them in. `memberships.join` now returns
  `{ joined: false, former: true }` for them; an invitation, or their directory adding them again, brings them back.
- bf97c6a: Docs: the Go `MaxStale` and Python `max_stale` options now say what they bound. Reading the database, a bundle is used
  while the last manifest hasn't expired (five minutes by default), not for `MaxStale`; the option's comment said
  otherwise.
- 9633158: Security: the published image and the product starter's image keep what each console instance has seen of the
  database in `/var/lib/core-platform`, declared as a volume, and the starter's compose file mounts one there. Before,
  the images wrote it nowhere: the write failed and was only logged, so every restart forgot it, and a database put back
  from an older copy went unnoticed. A production console now refuses to start when it can't write its state folder
  (`CORE_PLATFORM_STATE_DIR`, docs/security.md, section 5).
- f0ae437: Security: adding people to a team now follows the rule for assigning roles. Someone who can manage teams can add
  members only to teams whose roles they hold themselves, unless they can grant anything. Before, a User Admin could add
  themselves to a team that held Org Owner and get its access (docs/authz.md, section 3).
- dc12d9e: Security: the console now refuses a person's short-lived token as soon as they are suspended or removed, leave the
  token's org, or the org or App is removed, as it already did for keys, personal tokens and sessions. Before, such a
  token kept working at the console until it expired, up to 15 minutes later (docs/auth.md).
- 3f50ab0: Security: on an installation that was protected before, `core-platform trust upgrade` refuses while any record has no
  valid seal or any state key has no statement, and names them. Before, someone with owner access to the database could
  clear the record of protection and add records with no seal; the upgrade then sealed them as the platform's own and
  reported that nothing had changed. A console that finds the record missing now says so and points to
  `core-platform trust verify`, not to the upgrade (docs/security.md, section 1).
- 2613a54: The console header no longer makes React warn about a missing key for its command palette and actions.
- be52ec7: The API description (`openapi.json`) now carries the package's version instead of `0.0.0`.
- 2613a54: Public guides in `docs/`, with an architecture overview, a theme-token reference, a security policy and a code of
  conduct. The OpenAPI description names the console's real session cookie, `core-platform.session_token`, and its
  descriptions and the Go authorizer's error messages no longer cite internal notes.
- 2613a54: Fix the issues a pre-launch review found.
  
  - **Return paths**: a refused email or reset link's `callbackURL`, and every screen's return path, go only to this
    site. Paths a browser would take elsewhere, such as `/\t/evil.example`, are refused.
  - **Identity provider addresses**: an OIDC connection's discovery document, key set, token and user info endpoints
    must be public https addresses, unless their origin is in `trustedOrigins` (the CLI reads
    `CORE_PLATFORM_TRUSTED_ORIGINS`). Errors no longer echo what the address answered.
  - **Account lockout**: each sign-in attempt is counted before its password is checked, so parallel attempts can't get
    past 10 failures. A production console without `ipAddress` warns once at startup.
  - **Go authorizer**: with this version's bundle, which adds `actions[].appliesTo` and `resourceTypes`, it refuses an
    undeclared action or resource type, an App-scoped resource without its App, and an action on a type it doesn't
    apply to, as the console does.
  - **Modules in Apps**: turning modules on and off at once no longer loses one of the changes.
  - **Migrations**: each statement waits at most 10 seconds for a table lock (`ddlLockTimeoutMs`,
    `core-platform migrate --ddl-lock-timeout`), then the run fails and changes nothing. `pnpm check` refuses a new index
    on an existing table without a `-- locks:` reason. docs/database.md explains upgrading a large audit log.
  - **Connections**: `corePlatformPoolOptions()` and `watchPool()` in `./db` give a pool timeouts, and keep a dropped idle
    connection from ending the process. The reference console and the product starter use them.
  - **Scheduled work**: license notices and key expiry warnings left claimed by a run that stopped are sent by a run
    more than 30 minutes later. Migration 0019 adds `api_keys.expiry_warning_claimed_at`. Background cloud account checks
    run through Next's `after()`, so serverless runtimes finish them.
  - **List screens**: Apps, teams, App members and cloud accounts load every page, up to 1,000 rows, and say when they
    stop there.
- 2613a54: Fix six security issues a pre-launch review found.
  
  - **Granting counts the admin's own Deny rules.** An admin couldn't grant access a Deny rule takes from them, such as
    reading every project when they're denied production ones, or a particular App. Granting within what the Deny
    leaves, or a role with the same Deny, still works. A grant whose conditions need over 2,000 resources checked is
    refused.
  - **Key last use.** Using one key or personal token marked every other key in the installation as used, revoked ones
    included. Only the key used is updated now.
  - **SCIM manages only the org's verified domains.** It refuses to create, link or move an email outside them
    (`400`, `scimType: "invalidValue"`), and a SCIM token needs a verified domain first, so an org's identity provider
    can't own and later take over someone else's account.
  - **Go authorizer**:
    - A record the console refuses is moved to `<spool file>.rejected`, and the rest are sent, so one bad record no
      longer holds up the spool until every check denies. That file counts toward `SpoolMax`, so checks still deny if
      refusals persist.
    - Decisions whose record the console would refuse deny at once.
    - `Filter` writes one record per resource type.
    - Bundles refresh in the background, and records are sent without holding the spool's lock, so a slow console no
      longer slows checks.
  - **Production defaults.** The published image's console refuses to start without `DATABASE_URL`,
    `CORE_PLATFORM_BASE_URL` and `CORE_PLATFORM_AUTH_SECRET`, rather than using a secret written in this repository.
    `consoleMailer()` refuses to send in production unless `allowInProduction` or `CORE_PLATFORM_ALLOW_CONSOLE_MAILER=1`.

## 0.1.0-next.1

### Patch Changes

- be52ec7: The API description (`openapi.json`) now carries the package's version instead of `0.0.0`.

## 0.1.0-next.0

### Minor Changes

- 2613a54: Add authentication to `@avrik-ai/core-platform/server` and its screens to `@avrik-ai/core-platform/platform`.
  
  - `createCorePlatformAuth()` signs people in with an email and password, Google, GitHub or Microsoft, or their
    organization's SAML or OIDC single sign-on. Mount `auth.handler` at `/api/auth` and `auth.apiHandler` at
    `/api/core-platform/v1`.
  - `requireSession()`, `authenticateRequest()` and `unauthenticated()` check who is calling on every request. Sessions
    end after 8 idle hours or 24 hours, and removing a person, membership or org ends access on the next request.
  - People can belong to several orgs and switch between them (`switchOrg()`), without the organization plugin.
  - Service account keys, personal API tokens, and 15-minute EdDSA tokens with a published key set, for services, CLIs,
    agents and MCP servers. The new Go module `github.com/avrik-ai/core-platform/go` verifies the tokens.
  - SCIM 2.0 provisioning maps an identity provider's users and groups to members and teams.
  - `core-platform sso`, `core-platform scim` and `core-platform auth token` let installation operators configure SSO,
    SCIM and personal tokens until the admin screens arrive with authorization.
  - Seven screens: `SignInScreen`, `SignUpScreen`, `VerifyEmailScreen`, `ForgotPasswordScreen`, `ResetPasswordScreen`,
    `ChooseOrgScreen` and `NoOrgScreen`. The package stylesheet now also scans `./platform`.
  - `better-auth`, `@better-auth/sso` and `@better-auth/scim` are optional peer dependencies, needed only for `./server`.
  - `./db` adds the authentication, SSO and SCIM tables, `users.email_verified` and `users.image`,
    `org_members.last_sso_at` and `last_used_at`, and personal tokens in `api_keys`. `AUDIT_KINDS` gains
    `authentication`. All of these are additive migrations.
  - `docs/auth.md` covers setup, SSO and SCIM with the CLI, and verifying tokens in Go and Python.
- 2613a54: Add authorization to `@avrik-ai/core-platform/server` and its screens to `@avrik-ai/core-platform/platform`.
  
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
- 2613a54: The package is published as `@avrik-ai/core-platform`, under Avrik's npm scope, instead of `@avrik/core-platform`.
  Imports change from `@avrik/core-platform/...` to `@avrik-ai/core-platform/...`.
- 2613a54: core-platform is now under the Business Source License 1.1 instead of Apache-2.0. Non-production use stays free for
  everyone, and production use is free for organizations under US$1M in annual revenue and under US$1M in funding;
  larger organizations need a commercial license for production use. Each version becomes Apache-2.0 four years after
  it's published. LICENSING.md explains the terms.
- 2613a54: Add cloud accounts to `@avrik-ai/core-platform/server` and their screens to `@avrik-ai/core-platform/platform`.
  
  - **Setting up**: `createCorePlatformCloud(directory, { providers })` registers the `/cloud` routes on
    `auth.apiHandler`; create it in the same module as the authz and directory objects.
    - **Providers**: `awsProvider({ principalArn, templates? })` reaches customers' accounts with the installation's
      own AWS identity. `simulatedAwsProvider()` covers development and tests, and refuses production builds unless
      `CORE_PLATFORM_ALLOW_SIMULATED_CLOUD=1`.
    - **Optional peers**: `@aws-sdk/client-sts`, `-iam` and `-s3`, loaded on first use.
  - **Connecting**: each connection gets its own external ID and a generated CloudFormation template creating one role.
    - The admin pastes the role ARN. The platform assumes the role, confirms the account and checks the role's
      permissions with IAM's policy simulator.
    - One-click quick-create links need `templates`, an S3 location.
    - No credential is stored.
  - **Checking**: tests (at most 10 a minute), product uses, and `checkCloudAccounts(cloud)`, which products run daily
    from their scheduler, keep each account's status. Cloud admins get one email when an account fails and one when it
    recovers.
  - **Using accounts**:
    - `cloudAccess(access, { accountId, action })` returns 15-minute AWS credentials (at most 1 hour) for a module action
      on an account available in the current App.
    - Allowed regions are enforced with a session policy, and `SourceIdentity` names the caller.
    - `usableCloudAccounts()` and `CloudAccountSelect` list accounts for pickers.
    - Every request is one audit record.
    - `go/cloudaccess` and `docs/examples/cloud_access.py` do the same from Go and Python backends.
  - **Modules**: a module declares its own cloud account resource type and names it in `AppModule.cloud`, with the AWS
    permissions its role must grant.
  - **Permissions**: managing cloud accounts needs `platform:cloudaccount:manage` for the whole org. The built-in App
    Admin role gains `platform:cloudaccount:read` for its Apps.
  - **Screens**: `CloudAccountsScreen` (list, connect, details, test, edit, disconnect, reconnect), `CloudSetupScreen`
    and `CloudAccountSelect`.
  - **Database**: `./db` adds `cloud_connections`, `cloud_account_apps` and `cloud_account_checks`, and new columns on
    `cloud_accounts` and `orgs`. All migrations are additive.
    - **Deprecation**: `cloud_accounts.app_id` is deprecated. Feature 006 writes NULL and reads `scope` and
      `cloud_account_apps`; the migration copied existing values there.
  - **Docs**: `docs/cloud.md` covers setup, modules, scheduled checks and products' use.
- 2613a54: Add the module system and the console shell. Any product becomes a console by giving its brand, a
  landing page and one or more modules.
  
  - `defineModule()` in `./platform` declares a module's navigation, pages, dashboard, Admin pages and App settings tab
    on top of the platform's authorization and Apps. `createConsole()` and `consoleAccess()` in
    `./server` wire authentication, authorization and the directory for the product, and give it a root layout, the
    shell layout, the page, not-found, metadata, the API handlers, the proxy and a startup hook. A product's files are
    `console.ts` and a handful of one-line route files (`docs/console.md`).
  - Every console address is `/{org}/{app}/{module}/...`. Each page is checked three ways before it loads: the org's
    entitlement, the App's enabled modules, and the person's permission. A denial is not found; a paid module that's on
    but not entitled shows "not included".
  - The shell, after the upstream template: `ConsoleSidebar` with the org and App switchers, the modules' navigation, and
    the Settings and Admin menus from the design doc's Navigation table, hiding what the person can't use;
    `ConsoleHeader`, `Breadcrumbs`, `CommandPalette` (⌘K or ⌘J), `ThemeToggle`, `HomeTabs`, `SwitchingOrg`,
    `ModuleNotIncludedScreen`, `ConsoleError` and `ConsoleContextProvider`. `AccessProvider` takes the modules' states,
    and `Gate` says why a module's control is off.
  - The Org tenant and Single sign-on and SCIM screens, with their server functions and routes under
    `/api/core-platform/v1/org`: domains and their verification, SSO connections with a connection test, requiring SSO
    for a domain, and SCIM tokens. Each change and its audit record are written in one transaction, and changes that
    would lock people out are refused with `lockout`.
  - `defineBrand()` gains `tagline`, `favicon`, `fonts`, `email` (sender name, footer and button color), `links` (docs,
    support, terms and privacy), `orgCustomization` and `backgrounds`. The brand reaches every platform screen, the
    sign-in pages and the emails. With `orgCustomization`, the shell shows the org's logo, and org admins can
    set an accent color, which must contrast with the light theme (`OrgSettingsScreen` gains a `customization` prop).
  - `ModuleAuthorization.license` marks a paid module. The authorization bundle gains optional `paidModules` and
    `entitlements` (format 1, additive), and the Go module applies them with the same rule.
  - Every session route answers `409 { code: "org-changed" }` when the `x-core-platform-org` header names another org
    than the session's, so a tab left open in one org can't act on another.
  - `./db` adds `orgs.accent_color` with its check, and a trigger that rebuilds the authorization bundle when
    entitlements change. Both are additive.
  - `createConsole()` takes the cloud accounts as `cloud`, and then serves Admin › Cloud Settings with
    `CloudAccountsScreen` and `CloudSetupScreen`. Without it the group is hidden. `createCorePlatformCloud()`'s
    `paths.accounts` may contain `{org}`, which status emails replace with the org's slug.
  - `docker compose up` now runs the reference console on port 3000, next to the playground on 3001.
  
  **Upgrading**: a paid module's actions (a module whose App module declares `license: { required: true }`) are now
  refused unless the org holds an unexpired entitlement for it. Add entitlements for the orgs that use paid modules
  before upgrading. Free modules are unaffected.
- 2613a54: Add orgs, users, teams and Apps to `@avrik-ai/core-platform/server` and their screens to `@avrik-ai/core-platform/platform`.
  
  - `createCorePlatformDirectory(authz, { modules, orgs })` registers the directory's routes on `auth.apiHandler`.
    Create it in the same module as the authz object, and mount `directory.auth.apiHandler`.
  - **Members**: invitations by email with roles, re-checked when they're accepted against what the inviter may grant
    then; single-use links valid for 7 days; suspend, reactivate, remove and leave. New members get no default roles. An
    invitation also lets the invited address sign up when self sign-up is off.
  - **Apps**: create with modules (the creator becomes App Admin), the General and Members tabs, App-level invitations,
    and people search for App Admins.
  - **Modules**: `defineAppModule()` declares a module's license need and its App settings tab with a Zod schema. A
    module's actions are now denied, as not found, in Apps where the module is off, in the console and in backends.
    **Upgrade step**: turn modules on in existing Apps with `core-platform apps enable-module --module <id> --all-orgs
    --all-apps`.
  - **Teams**: create, rename and delete teams, change their members, and give them roles. Identity-provider teams and
    members are read-only, except their roles.
  - **Orgs**: settings and logo, making another member Org Owner, scheduled deletion that any Org Owner can cancel for 30
    days, and creating orgs from the console when the installation allows it (`orgs.allowCreation`, off by default).
  - **Switching**: `OrgSwitcher`, `AppSwitcher`, `homeFor()`, `requireApp()` and `NoAccessScreen`. When the current org
    stops being reachable, the choose-org and no-org screens say why (`?notice=org-unavailable`).
  - **Settings**: Profile, Preferences, Account security, Personal API tokens (with rotation), My access and
    Organization.
  - Pictures and logos are stored by the platform and served through signed links that expire. `imageUrlFor()` turns a
    stored reference into a link.
  - `sesMailer()` sends email through Amazon SES; `@aws-sdk/client-sesv2` is an optional peer.
  - Screens: `MembersScreen`, `TeamsScreen`, `AppsScreen`, `AppSettingsScreen`, `OrgSettingsScreen`, `CreateOrgScreen`,
    `OrgDeletionScreen`, `InvitationScreen`, `NoAccessScreen` and the six Settings screens. `DataTable` gains an optional
    `hideSearch` prop.
  - `./db` adds `invitations` and `images`, and new columns on `orgs`, `users` and `org_members`. Role assignments are now
    unique per org, which fixes a person being unable to hold a built-in role, such as Org Owner, in two orgs. All
    migrations are additive.
  - Feature 004's bundle gains `appModules`, and `go/authz` and `docs/examples/authorize.py` apply the same rule.
  - CLI: `core-platform org create`, `org restore`, `org housekeeping` and `apps enable-module`.
  - `docs/directory.md` covers setup, the screens and the CLI.
- 2613a54: Editions and extension points. Consoles take `extensions` beside `modules`: build-time packages admitted
  only with a certificate signed by Avrik's keys, which can add sign-in providers, directory provisioning, permission
  rule kinds, Admin pages, dashboards and API routes. Sign-in requirements now live in core-platform, keep refusing
  password sign-in for their domains when no extension provides them, and an operator can list and lift them with
  `core-platform signin requirements`. Enterprise SSO, domain verification, SCIM provisioning and the attribute, tag
  and creator conditions leave core-platform before its first release; existing data is kept for the enterprise edition
  to adopt.
- 2613a54: `@avrik-ai/core-platform/server` exports the extension API ([docs/editions.md](../docs/editions.md)): `defineExtension`,
  `ExtensionDeclarationError`, `ProvisioningError`, `cedarString` for rule kinds that compile conditions, and the types
  of extensions, sign-in providers, rule kinds, Admin items and the provisioning API.
- 2613a54: Give extensions `services.auth.handler`, the console's Better Auth handler for requests under `/api/auth`, so an
  extension route can serve a plugin's endpoints at another address, hooks and rate limits included. It's null in
  one-off commands.
- 2613a54: Let an extension's sign-in provider set Better Auth's rate limits for its own paths with `rateLimits`, or turn them
  off with `false` where it limits requests itself. `defineExtension` refuses rules for the paths core-platform limits.
- 2613a54: Give extensions their services: `connect(services)` on `defineExtension`, with the database, authorization, sign-in
  requirements, provisioning, first sign-in memberships, audit records for declared actions, and secrets encrypted with a
  key derived from the auth secret; `extensionServices` builds the same for one-off commands. An extension Admin item's
  `unlicensed` may choose per org. `./server` now also exports `errorResponse`, `SignInRequirementError` and the route,
  auth and resource types extensions use.
  
  `./db` now also exports `corePlatformMigrationStatus`, so an extension's migrate command can refuse to run before
  core-platform's migrations.
  
  Extension routes now refuse a change made with a session cookie from another site (`forbidden_origin`), as platform
  routes do.
  
  `cp.licensing.grant` now accepts an extension's licensed feature, as license keys already did.
- 2613a54: Add `@avrik-ai/core-platform/extensions`: `defineExtension`, `extensionServices`, their errors and types, and the
  provisioning API's types, without the console. An extension's one-off commands, such as its migrate command, can bundle
  it on its own, with no React, Next.js or screens. `./server` still exports the same.
- 2613a54: Initial release of the design system: 63 components, theme tokens with light and dark modes, product branding, and data table, chart, KPI and date-range widgets.
- 2613a54: Add service accounts and API keys, the audit log screen and export, a described REST API with a typed client, and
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
- 2613a54: Add licensing and paid module enablement.
  
  - **License keys**: Ed25519-signed JWTs (`typ: avrik-license+jwt`), verified offline against Avrik's public keys,
    which the package carries. An Org Owner adds the org's key on Admin › General Settings › License and modules;
    operators install an installation-wide key with `core-platform license install`. Keys are verified again whenever
    the authorization snapshot is built, so a test-signed key never counts on a production build.
  - **`verifyLicense(key, { module, orgId?, installationId?, now?, testKeys? })`** in `./server`, and
    `licensing.Verify(token, licensing.Options{...})` in the new Go package `github.com/avrik-ai/core-platform/go/licensing`,
    let a paid module check its own license. They give the same answer for every case in the shared fixtures.
    `licenseKeysFor(access)` and Go's `Authorizer.LicenseKeys(ctx, orgID)` return the keys covering an org.
  - **Stages**: active, expiring (30 days before the end), grace (14 days by default), read-only (30 days by default:
    only reading actions) and locked, computed from the dates at decision time. No stage deletes or changes data, and
    renewing restores everything at once.
  - **Seats and App limits** on paid modules: Org Owners assign seats on License and modules, and turning a paid module
    on past its App limit is refused with `limit` (`code: "app-limit"`). Seats never refuse invitations, roles or team changes, and a
    seat goes with its holder's membership. Free modules and platform features are never limited.
  - **Billing grants**: `cp.licensing.grant()`, `revoke()` and `list()` for a billing system's own code, and
    `core-platform entitlements grant|revoke|list` for operators. Grants are repeatable upserts, independent of keys.
  - **Notices**: `cp.licensing.sendNotices()`, run daily, emails Org Owners 30, 7 and 1 day before the end and when grace,
    read-only and locked begin, once each, in the console's brand. Org Owners see notices in the shell.
  - **Screens**: `LicenseScreen`, `ModuleUnavailableScreen` (variants `upgrade`, `renew`, `no-seat` and `over-limit`;
    `ModuleNotIncludedScreen` stays as a deprecated alias), `ReadOnlyNotice` and `LicenseNotices`. `AccessProvider`'s
    module states gain `not-licensed`, `locked`, `read-only`, `no-seat` and `over-limit`; `not-entitled` is still
    accepted. Settings › Organization shows the plan and each paid module's stage.
  - **Declarations**: `defineModule({ upgrade: { text, href, label } })` for paid modules, and `defineBrand`'s
    `links.sales`. `createConsole({ licensing: { keys: false } })` for hosted installs that take licenses from billing.
  - **Authorization bundle** (format 1, additive): `actions[].level`, `licensing`, `licenseKeys` and
    `invalidLicenseKeys`. The gate in TypeScript, Go and Python adds the reasons `module-read-only`, `module-no-seat` and
    `module-over-limit`, and Go and Python now record the reason in decision records.
  - **`./db`**: the tables `installation`, `licenses`, `module_seats` and `license_notices`, the columns
    `entitlements.grace_days`, `entitlements.read_only_days` and `apps.modules_enabled_at`, and the check
    `entitlements_limits_shape`. Migration `0018_licensing` is additive.
  - Licensing refusals use the existing error codes, with `code` naming them: `limit` (429) with
    `code: "seat-limit"` or `"app-limit"`, and `managed` (409) with `code: "module-read-only"` or `"keys-disabled"`. A
    refused key is `invalid` with `reason`. No error code is added, so the API document stays additive.
  
  **Upgrade notes**:
  
  - Entitlements with an end date now get 14 days of grace and 30 days read-only before they lock, instead of being cut
    off at once. Set `grace_days` and `read_only_days` to 0 on a grant to keep the old behavior.
  - The bundle's `entitlements[module]` now holds the read-only start instead of the end date. It still means "refuse
    after this", so Go and Python services built before this release keep full use through grace and refuse from
    read-only on, which is stricter, never looser.
  - No production license key verifies until a maintainer adds Avrik's first public key from `platform-ops`; the
    release check `pnpm check:license-keys` refuses a non-prerelease version until then (docs/licensing.md).
- 2613a54: Modules record their own audit events.
  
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
- 2613a54: Add the platform's data model and migrations to `@avrik-ai/core-platform/db`.
  
  - Fifteen tables in the Postgres schema `core_platform`: users, orgs, org memberships, teams, team memberships, Apps,
    entitlements, cloud accounts, roles, policies, service accounts, role assignments, API keys, the audit log and the
    module registry. Integrity rules are enforced by the database itself.
  - `migrateCorePlatform(db)` and `core-platform migrate`, with a lock against concurrent runs and a check that refuses
    to run against a database migrated by a newer version. `core-platform migrate status` reports pending migrations.
  - `core-platform seed`, for development only, adds a demo org, App and admin user.
  - `drizzle-orm` and `pg` are optional peer dependencies, needed only for `./db`.
  - `docs/database.md` covers product setup, deploy order, read-only access for backend services and AWS Lambda.
- 2613a54: Add the Python SDK, `avrik-core-platform` on PyPI, released with the same version as the npm package and the Go
  module ([docs/python.md](../docs/python.md)).
  
  - **Tokens**: `Verifier` checks the console's short-lived tokens offline, with a key cache that survives console
    outages and verifies rotated keys at once. `ServiceTokens` exchanges a service account key for a short-lived token.
  - **Authorization**: `Authorizer` decides locally from each org's bundle with the console's answers, including the
    checks the console makes before deciding and the paid module gates. It refreshes bundles in the background, never
    waits on a slow console while a bundle is under a minute old, and fails closed.
  - **Decision records**: every decision is written to a durable spool before the check returns and delivered to the
    audit log, with Go's file format, so Go and Python processes can share a folder. Records the console refuses are
    set aside; the spool's limit makes checks deny rather than go unaudited.
  - **Cloud access and licensing**: `CloudAccess` gets a connected account's short-lived credentials; `licensing.verify`
    checks a paid module's license keys offline.
  - **Integrations**: FastAPI dependencies and exception handlers (401 and 404 in the platform's error shape), gRPC
    interceptors for sync and async servers (`UNAUTHENTICATED` and `NOT_FOUND`), and OpenTelemetry metrics.
  - **Parity**: the SDK's tests run the shared token, authorization and license fixtures, and drive it against a
    console on real Postgres.
  - **CI and releases**: a `python` job in `pnpm ci:local` on Python 3.12 and 3.13; the preflight needs uv 0.13.0. The
    release builds every artifact before publishing any, publishes the Python package to PyPI with `UV_PUBLISH_TOKEN`,
    and its rehearsal installs it from a local index and runs a smoke check against the image's console.
  - **License allow-list**: moved to `scripts/license-allow-list.json`, shared by the npm and Python checks.
  - **Removed**: the copyable examples `docs/examples/authorize.py`, `verify_token.py` and `cloud_access.py`; the SDK
    replaces them.
- 2613a54: License an extension's rule kinds with its feature: without the license for changes, the permission builder keeps and
  removes their conditions but refuses adding or changing one, in saves and rollbacks, with `module-not-entitled` or
  `module-read-only`.
- 2613a54: Single-org and multi-org installations. `directory.orgs.mode` (or `CORE_PLATFORM_ORG_MODE`) chooses the mode, and
  single-org is the default. A single-org installation never shows its org: addresses carry no org, there's no org
  selector, chooser or create-org screen, and Admin reads as the installation's settings. Start refuses a single-org
  installation with more than one org and shows a setup page while it has none. The mode is recorded in the new
  `core_platform.installation` table, which the operator CLI reads; `core-platform status` reports it.
  
  In a multi-org installation the address alone chooses the org. A page renders the org in its address, and requests
  from it name their org with `x-core-platform-org`, which now selects the org instead of refusing with `org_changed`,
  so two tabs act in two orgs. `/` and sign-in land in the last-used org. `useConsoleFetch()` from `./platform` sends the
  header for extension and product screens.
  
  The console no longer has an org selector: its sidebar has no `OrgSwitcher`, its search lists no orgs, and it serves no
  `/choose-org` page or switch step. `OrgSwitcher` and `ChooseOrgScreen` remain for apps built without the console shell.
  Removed: `SwitchingOrg` and the `org_changed` error.
  
  Org-level changes are Org Admin and Org Owner only: Org Admin can now manage the license, and Security Admin no longer
  holds `platform:auth:manage`.

### Patch Changes

- 2613a54: The console header no longer makes React warn about a missing key for its command palette and actions.
- 2613a54: Public guides in `docs/`, with an architecture overview, a theme-token reference, a security policy and a code of
  conduct. The OpenAPI description names the console's real session cookie, `core-platform.session_token`, and its
  descriptions and the Go authorizer's error messages no longer cite internal notes.
- 2613a54: Fix the issues a pre-launch review found.
  
  - **Return paths**: a refused email or reset link's `callbackURL`, and every screen's return path, go only to this
    site. Paths a browser would take elsewhere, such as `/\t/evil.example`, are refused.
  - **Identity provider addresses**: an OIDC connection's discovery document, key set, token and user info endpoints
    must be public https addresses, unless their origin is in `trustedOrigins` (the CLI reads
    `CORE_PLATFORM_TRUSTED_ORIGINS`). Errors no longer echo what the address answered.
  - **Account lockout**: each sign-in attempt is counted before its password is checked, so parallel attempts can't get
    past 10 failures. A production console without `ipAddress` warns once at startup.
  - **Go authorizer**: with this version's bundle, which adds `actions[].appliesTo` and `resourceTypes`, it refuses an
    undeclared action or resource type, an App-scoped resource without its App, and an action on a type it doesn't
    apply to, as the console does.
  - **Modules in Apps**: turning modules on and off at once no longer loses one of the changes.
  - **Migrations**: each statement waits at most 10 seconds for a table lock (`ddlLockTimeoutMs`,
    `core-platform migrate --ddl-lock-timeout`), then the run fails and changes nothing. `pnpm check` refuses a new index
    on an existing table without a `-- locks:` reason. docs/database.md explains upgrading a large audit log.
  - **Connections**: `corePlatformPoolOptions()` and `watchPool()` in `./db` give a pool timeouts, and keep a dropped idle
    connection from ending the process. The reference console and the product starter use them.
  - **Scheduled work**: license notices and key expiry warnings left claimed by a run that stopped are sent by a run
    more than 30 minutes later. Migration 0019 adds `api_keys.expiry_warning_claimed_at`. Background cloud account checks
    run through Next's `after()`, so serverless runtimes finish them.
  - **List screens**: Apps, teams, App members and cloud accounts load every page, up to 1,000 rows, and say when they
    stop there.
- 2613a54: Fix six security issues a pre-launch review found.
  
  - **Granting counts the admin's own Deny rules.** An admin couldn't grant access a Deny rule takes from them, such as
    reading every project when they're denied production ones, or a particular App. Granting within what the Deny
    leaves, or a role with the same Deny, still works. A grant whose conditions need over 2,000 resources checked is
    refused.
  - **Key last use.** Using one key or personal token marked every other key in the installation as used, revoked ones
    included. Only the key used is updated now.
  - **SCIM manages only the org's verified domains.** It refuses to create, link or move an email outside them
    (`400`, `scimType: "invalidValue"`), and a SCIM token needs a verified domain first, so an org's identity provider
    can't own and later take over someone else's account.
  - **Go authorizer**:
    - A record the console refuses is moved to `<spool file>.rejected`, and the rest are sent, so one bad record no
      longer holds up the spool until every check denies. That file counts toward `SpoolMax`, so checks still deny if
      refusals persist.
    - Decisions whose record the console would refuse deny at once.
    - `Filter` writes one record per resource type.
    - Bundles refresh in the background, and records are sent without holding the spool's lock, so a slow console no
      longer slows checks.
  - **Production defaults.** The published image's console refuses to start without `DATABASE_URL`,
    `CORE_PLATFORM_BASE_URL` and `CORE_PLATFORM_AUTH_SECRET`, rather than using a secret written in this repository.
    `consoleMailer()` refuses to send in production unless `allowInProduction` or `CORE_PLATFORM_ALLOW_CONSOLE_MAILER=1`.
