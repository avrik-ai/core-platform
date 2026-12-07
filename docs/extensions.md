# Extensions

An extension adds platform features to a console: ways to sign in, directory provisioning, Admin pages and API routes.
Product features belong in modules ([console.md](console.md)). core-platform's own single sign-on and SCIM are an
extension, which a product chooses to include ([identity-providers.md](identity-providers.md)). A product or a third party
can write others.

## Extension points

A console takes extensions in `createConsole({ extensions: [...] })`. `@avrik-ai/core-platform/extensions` exports
`defineExtension`, and `extensionServices` for an extension's own commands, without the console.

An extension can contribute:

| Point | What it adds |
| --- | --- |
| Sign-in providers | Ways to sign in, with their own sign-in options. Their hooks can only refuse; core's own sign-in requirement check always runs first. A provider sets rate limits only for its own paths, never for a path core-platform or Better Auth serves |
| Directory provisioning | People and teams kept in step with another system, marked as managed by it |
| Admin items | Pages in the platform's Admin groups (General Settings, Organization, Security) |
| API routes | Routes under `/api/core-platform/v1`, described like the platform's own ([api.md](api.md)) |
| Platform actions | `platform:<noun>:<verb>` actions that join built-in roles, and audit actions it records as admin changes |
| A licensed feature | One feature, such as `enterprise`, gated by the platform's license checks like a paid module |
| Sealed tables | The extension's own records that grant or restrict access, sealed and counted in their org's statement like the platform's. Its migrate command calls `sealExtensionTables` with them after its migrations, which brings them under seal on an installation that's already protected ([security.md](security.md), section 3) |

What an extension can and can't do:

- **Admission**: the product chooses its extensions, by passing them to `createConsole`. An extension with a
  licensed feature brings the public keys its license keys are signed with, as `licensing.publicKeys`, and the console
  trusts them like the product's own ([licensing.md](licensing.md), section 4).
- **Data**: an extension from outside this repository writes only its own database schema. It changes core-platform's data through the services it
  is given, which record its audit actions, name only its own sign-in providers, and keep its encrypted secrets apart
  from other extensions'.
- **Without a license**: the feature's actions that read or remove settings keep working, and only changing them is
  refused (`module-not-entitled` or `module-read-only`). An Admin item opens read-only with an upgrade notice, or shows
  the upgrade screen.
- **Home dashboards** from extensions aren't supported yet; an extension that declares one is refused at startup.

If an extension is removed from an installation, the sign-in requirements that name its provider stay in force, so nobody
in those domains can sign in with a password. The console warns about them when it starts. An operator lists and lifts
them with `core-platform signin requirements` ([auth.md](auth.md), section 3).

`pnpm test:db tests/db/extensions` exercises every extension point with the test extension in
[tests/extensions/](../tests/extensions/), and `CORE_PLATFORM_TEST_EXTENSIONS=1` loads it in the authentication test app.
