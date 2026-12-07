# Single sign-on and SCIM

How an org connects its own identity provider, such as Okta, Microsoft Entra ID or Google Workspace:

- **Single sign-on**: people sign in through the org's identity provider, with OIDC or SAML 2.0. The org can require it
  for the email domains it has verified.
- **SCIM**: the identity provider adds, updates and deactivates the org's people and teams by itself, with SCIM 2.0.

Both are part of core-platform and need no license key. Both are also optional: a product decides whether its console
includes them, each installation can turn either off, and in a console that has them each org decides whether to use
them. Nothing changes for an org that connects no identity provider.

## 1. Adding them to a console

Install the two Better Auth plugins, with `better-auth` 1.7.25 or later:

```bash
pnpm add better-auth@^1.7.25 @better-auth/sso@~1.7.25 @better-auth/scim@~1.7.25
```

Then pass the extension to `createConsole` ([console.md](console.md)):

```ts
import { identityProviders, identityProvidersFromEnvironment } from "@avrik-ai/core-platform/identity";

export const cp = createConsole({
  // …
  extensions: [...identityProviders(identityProvidersFromEnvironment())],
});
```

A console that leaves it out offers neither and doesn't need the plugins. The tables come with
`core-platform migrate` either way, and stay empty until they're used.

`identityProviders()` takes:

| Option | What it does |
| --- | --- |
| `sso` | Single sign-on. Default `true` |
| `scim` | SCIM. Default `true` |
| `trustedOrigins` | Origins of identity providers at a private address or over plain http, such as `https://idp.corp.internal`. Without it, the console connects only to public https addresses |
| `resolveTxt` | Your own DNS TXT lookup for verifying domains. Default: the system's resolver |
| `licensing` | Makes both a licensed feature of your product (section 7). Default: every org can use them |

`identityProvidersFromEnvironment()` reads the first three from the environment, so whoever runs the console can choose
without a code change:

| Variable | Value |
| --- | --- |
| `CORE_PLATFORM_SSO` | `on` (the default) or `off` |
| `CORE_PLATFORM_SCIM` | `on` (the default) or `off` |
| `CORE_PLATFORM_SSO_TRUSTED_ORIGINS` | `trustedOrigins`, separated by commas |

The console doesn't start with any other value for a switch, so a typo can't leave on something you meant to turn off.

## 2. Verifying a domain

An org proves it owns an email domain before a connection can sign that domain's people in, or SCIM can add them. On
Admin › Organization › Domains, an Org Admin adds the domain, creates the DNS TXT record the page shows, and selects
Verify.

- **Only a verified domain is held.** Any org can add a domain nobody has verified, and each gets its own record to
  create. The first to have its record in the domain's DNS holds the domain. After that, another org that adds or
  verifies it is told it's taken, without saying by whom.
- **Remove a domain the org no longer owns.** A verified domain isn't checked again, so it stays with the org that
  verified it until that org removes it.

## 3. Single sign-on

On Admin › Security › Single sign-on and SCIM, an Org Admin adds a connection for one or more verified domains:

- **OIDC**: the issuer, client ID and client secret.
- **SAML**: the identity provider's metadata, as XML.

Test checks the connection without signing anyone in. People then choose "Sign in with single sign-on" on the sign-in
page and enter their work email. Someone who signs in this way for the first time joins the org with no roles.

**Requiring it.** An Org Admin who is signed in through the org's identity provider can require single sign-on for a
domain. Password and social sign-in are then refused for that domain, and people are sent to their identity provider
([auth.md](auth.md), section 3). The org can't remove a required domain's last connection until it lifts the
requirement.

**SAML.** A SAML response is accepted only in the browser that started the sign-in, within five minutes. Otherwise the
person is sent back to the sign-in page to start again.

**Client secrets** are encrypted with a key derived from the console's auth secret. After changing the auth secret, an
admin has to enter each OIDC connection's client secret again. Until then those connections refuse sign-ins.

## 4. SCIM

On the SCIM tab, an Org Admin creates a token for the identity provider. The page shows the token once, with the base
URL to give the identity provider: `<console>/api/core-platform/v1/scim/v2`. Only a hash of the token is stored.

- **Managed people and teams.** People and teams that SCIM adds are marked as managed by it, and admins can't change
  in the console what the identity provider decides. Roles are still assigned in the console, to people or teams.
- **Limits.** Each token can make 1,200 requests a minute. Past that, requests get `429` with `Retry-After`.
- **To change a token's secret, replace it.** The old secret stops working at once, and the identity provider goes on
  managing the same people with the new one.
- **Revoking ends the connection.** The people and teams it added stay, with their access, and admins manage them. A
  token created later doesn't take them over, so remove the people who shouldn't stay.

## 5. Turning single sign-on off

Set `CORE_PLATFORM_SSO=off` and restart the console. The sign-in button, the connections page, their API routes and the
sign-in callbacks are gone. The connections stay stored, and work again when it's turned back on.

**Lift the requirements first.** A domain that requires single sign-on goes on refusing passwords while it's off, because
turning a switch must not quietly allow a sign-in the org ruled out. An admin lifts them on the Domains tab, or an
operator does, before or after:

```bash
core-platform signin requirements list --org acme
core-platform signin requirements remove --org acme --domain acme.com --yes
```

A console that starts with a requirement nobody can meet logs a warning naming the org and the command.

People who have only ever signed in through the identity provider have no password. Once the requirement is lifted, they
choose "Forgot password" on the sign-in page to set one.

## 6. Turning SCIM off

Set `CORE_PLATFORM_SCIM=off` and restart the console. The SCIM endpoints answer `404`, so the identity provider can no
longer add or deactivate anyone. **From then on, remove leavers in the console**: deactivating them in the identity
provider no longer does it.

People and teams that SCIM managed keep their access, but stay marked as managed, so admins can't change them. If SCIM
isn't coming back, release them, org by org:

```bash
core-platform scim release --org acme          # shows what it would do
core-platform scim release --org acme --yes    # revokes the org's tokens and releases its people and teams
```

Nobody loses access, and the changes are in the audit log. A console that starts with SCIM off and people it still
manages logs a warning naming the orgs.

With SCIM on, if an org's members or teams have drifted from its directory, such as after a failed request, bring them
back in line:

```bash
core-platform scim reconcile --org acme          # shows the changes
core-platform scim reconcile --org acme --yes    # makes them, audited
```

Both commands need `DATABASE_URL` and the installation key ([security.md](security.md), section 2). `--json` prints the
result as JSON. They exit 2 for a usage error and 7 for an org that doesn't exist.

## 7. Selling them as part of your product

By default every org can use both. To offer them only to orgs whose license includes them, name a feature:

```ts
identityProviders({
  ...identityProvidersFromEnvironment(),
  licensing: { feature: "enterprise" },
});
```

License keys and billing grants then name `enterprise` like a paid module ([licensing.md](licensing.md)). When an org's
license ends, what it already uses keeps working, read-only: people keep signing in and the identity provider keeps
syncing. Admins can view and remove connections, domains and tokens, and lift a requirement, but not add or change them.

## 8. Who can manage them, and how they're protected

| Action | Held by |
| --- | --- |
| `platform:sso:read` | Org Owner, Org Admin, Security Admin, Auditor |
| `platform:sso:manage`, `platform:sso:remove` | Org Owner, Org Admin |

Every change is in the audit log. Domains, connections and SCIM tokens are sealed, like the platform's other records that
grant access: one written or changed with SQL signs nobody in and provisions nothing ([security.md](security.md)).

The console's copy of the SCIM directory isn't sealed. Someone who can write to the database could change a group there,
and the group's next sync would apply it to the team ([security.md](security.md), section 1). Let only the console write
to the database.
