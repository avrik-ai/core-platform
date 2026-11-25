# Editions

The platform ships in two editions:

- **core-platform**, this repository: source-available under the Business Source License 1.1, complete and secure on
  its own. Non-production use is free for everyone, and production use is free for organizations under US$1M in
  revenue and funding ([LICENSING.md](../LICENSING.md)).
- **core-platform-ee**: the commercial enterprise edition, a separate package that builds on core-platform through its
  extension points. It's licensed with one feature, `enterprise`, which a license key or billing grant names like a
  paid module ([licensing.md](licensing.md)).

Every feature is in exactly one edition. Nothing in core-platform needs the enterprise edition or a license key. The
BSL's terms for production use are a separate matter ([LICENSING.md](../LICENSING.md)).

## core-platform

This edition holds the security baseline, which is never enterprise-only:

| Area | Features |
| --- | --- |
| Sign-in | Email and password, social sign-in (Google, GitHub, Microsoft), sessions and their limits, account recovery, email verification ([auth.md](auth.md)) |
| Sign-in requirements | Requirements to sign in through a provider, enforced for their domains, and lifted by an operator with `core-platform signin requirements` ([auth.md](auth.md)) |
| Directory | Orgs, single-org and multi-org installations, users, members, invitations, teams, Apps and modules in Apps ([directory.md](directory.md)) |
| Authorization | Cedar on the server, built-in roles, custom roles with Allow and Deny rules by module, resource type, actions and scope, guardrails, the policy simulator and effective permissions ([authz.md](authz.md)) |
| Credentials | API keys, service accounts, personal tokens and short-lived tokens ([keys.md](keys.md)) |
| Audit | The audit log with search, filters and export, retention, and module events ([audit.md](audit.md)) |
| Backends | The Go and Python token verifiers and authorizers ([authz.md](authz.md), [python.md](python.md)) |
| Console | The console shell, Admin screens, cloud accounts, licensing and paid modules ([console.md](console.md), [cloud.md](cloud.md), [licensing.md](licensing.md)) |
| Tamper protection | Sealed records, encrypted policies, keyed password storage, the audit log's chain, and the installation key from a file or the environment ([security.md](security.md)) |
| Security fixes | Every security fix and vulnerability mitigation |

## core-platform-ee

| Area | Features |
| --- | --- |
| Enterprise SSO | OIDC and SAML connections, testing them, domain verification, and requiring single sign-on for a verified domain |
| Directory provisioning | SCIM 2.0 provisioning of people and teams |
| Conditions | Permission rules that test a resource's attributes, its tags or who created it |
| Screens | Enhanced Admin screens |
| Key custody | The installation key held in a cloud key service and unwrapped when the console or a backend starts |

When an org's enterprise license ends, the security settings it already uses keep working, read-only: people keep
signing in through single sign-on, the identity provider keeps provisioning, and conditions keep applying. Admins can
view and remove those settings until the license is renewed. In the permission builder, they can remove conditions
from a rule, but not add or change one.

If the enterprise edition is removed from an installation:

- **Sign-in requirements stay in force**, so nobody in those domains can sign in with a password. An operator lists
  and lifts them with `core-platform signin requirements list` and `remove`, the only way once no extension provides
  their provider ([auth.md](auth.md)).
- **Rules with conditions fail closed**: Allow rules with them grant nothing, and Deny rules apply without them
  ([authz.md](authz.md)).

## Extension points

The enterprise edition plugs into core-platform the same way product modules do, through public extension points. A
console takes extensions in `createConsole({ extensions: [...] })`, and `@avrik-ai/core-platform/extensions` exports
`defineExtension` and `extensionServices` for an extension's own commands, without the console.

An extension can contribute:

| Point | What it adds |
| --- | --- |
| Sign-in providers | Ways to sign in, with their own sign-in options. Their hooks can only refuse; core's own sign-in requirement check always runs first |
| Directory provisioning | People and teams kept in step with another system, marked as managed by it |
| Rule kinds | Kinds of condition for permission rules, compiled to Cedar. They can only narrow a rule, and a rule whose kind isn't installed fails closed |
| Admin items | Pages in the platform's Admin groups (General Settings, Organization, Security) |
| API routes | Routes under `/api/core-platform/v1`, described like the platform's own ([api.md](api.md)) |
| Platform actions | `platform:<noun>:<verb>` actions that join built-in roles, and audit actions it records as admin changes |
| A licensed feature | One feature, such as `enterprise`, gated by the platform's license checks like a paid module |
| Sealed tables | The extension's own records that grant or restrict access, sealed and counted in their org's statement like the platform's ([security.md](security.md)) |
| Key providers | Where the installation key comes from, passed as `createConsole({ trust: { keys } })` |

What an extension can and can't do:

- **Admission**: the console admits only an extension with a certificate in the license-key format, signed by a key
  from the same set that signs license keys ([licensing.md](licensing.md)). The extension points are reserved for
  extensions signed by Avrik.
- **Data**: an extension writes only its own database schema. It changes core-platform's data through the services it
  is given, which record its audit actions, name only its own sign-in providers, and keep its encrypted secrets apart
  from other extensions'.
- **Without a license**: the feature's actions that read or remove settings keep working, and only changing them is
  refused (`module-not-entitled` or `module-read-only`). An Admin item opens read-only with an upgrade notice, or shows
  the upgrade screen.
- **Home dashboards** from extensions aren't supported yet; an extension that declares one is refused at startup.

core-platform never imports, names or looks for the enterprise edition. `pnpm check:editions` fails when code, tests,
examples or a `package.json` name it. `pnpm test:db tests/db/extensions` exercises every extension point with the
test extension in [tests/extensions/](../tests/extensions/), and `CORE_PLATFORM_TEST_EXTENSIONS=1` loads it in the
authentication test app.
