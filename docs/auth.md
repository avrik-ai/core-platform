# Authentication

How a product console signs people in, and how services and backends authenticate, with
`@avrik-ai/core-platform/server` and `@avrik-ai/core-platform/platform`.

Authentication establishes who is calling and in which org. Deciding what they may do is authorization, covered in
[authz.md](authz.md).

A console built with `createConsole` ([console.md](console.md)) mounts the handlers and screens below for you, and takes
the same options under `auth`. Use this guide directly when you build a product without the console shell, or to
understand what the console sets up.

## 1. Setting up

Install the optional peers that `./server` needs:

```bash
pnpm add better-auth@^1.7.18 drizzle-orm pg
```

Create one auth object for the console, in a server-only module:

```ts
// lib/auth.ts
import "server-only";

import { consoleMailer, createCorePlatformAuth } from "@avrik-ai/core-platform/server";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

export const auth = createCorePlatformAuth({
  db: drizzle(new pg.Pool({ connectionString: process.env.DATABASE_URL })),
  baseURL: process.env.CORE_PLATFORM_BASE_URL!, // https://console.example.com
  secret: process.env.CORE_PLATFORM_AUTH_SECRET!, // at least 32 random characters
  mailer: consoleMailer(), // development only: it logs sign-in links
  brand: { name: "Acme", logoUrl: "https://console.example.com/logo.png", primaryColor: "#2563eb" },
});
```

`createCorePlatformAuth` throws when `secret` is shorter than 32 characters, or when `baseURL` doesn't use `https`
outside `localhost` and `127.0.0.1`. For production email, use `sesMailer` ([directory.md](directory.md)).

Mount the two handlers. The browser uses the first; services, CLIs and backends use the versioned API
([api.md](api.md)):

```ts
// app/api/auth/[...all]/route.ts
import { auth } from "@/lib/auth";
export const { GET, POST } = auth.handler;

// app/api/core-platform/v1/[...path]/route.ts
import { auth } from "@/lib/auth";
export const { GET, POST, PUT, PATCH, DELETE } = auth.apiHandler;
```

Mount the screens at these routes, or pass `paths` to each screen and `pages` to `createCorePlatformAuth`:

| Route | Screen |
| --- | --- |
| `/sign-in` | `<SignInScreen providers={getEnabledProviders(auth)} passwordSignIn={getSignInMethods(auth).includes("email")} />` |
| `/sign-up` | `<SignUpScreen />` |
| `/verify-email` | `<VerifyEmailScreen />` |
| `/forgot-password` | `<ForgotPasswordScreen />` |
| `/reset-password` | `<ResetPasswordScreen />` |
| `/choose-org` | `<ChooseOrgScreen />` |
| `/no-org` | `<NoOrgScreen />` |

With email off, don't mount `/sign-up`, `/forgot-password` or `/reset-password`. Pass the same `passwordSignIn` to
`InvitationScreen` and `AccountSecurityScreen`, so they don't offer creating or changing a password.

Every screen also takes `authBasePath` (where you mount `auth.handler`, default `/api/auth`) and `afterSignInPath`
(default `/`). `SignInScreen` takes `signInOptions={getSignInOptions(auth)}` for ways to sign in that extensions add
([extensions.md](extensions.md)).

The screens use the package's components and your product's theme tokens ([theme-tokens.md](theme-tokens.md)). The
package stylesheet already scans `./platform`, so their classes are generated.

Protect pages and route handlers:

```ts
// A server component or server action. Redirects to sign-in, and with requireOrg, to the choose-org screen.
const identity = await requireSession(auth, { requireOrg: true, returnTo: "/apps" });

// A route handler: a session cookie, an API key, a personal token or a short-lived token.
const identity = await authenticateRequest(auth, request);
if (!identity) return unauthenticated();
```

`identity` holds the principal (a user or a service account), the current `orgId`, the `appId` a credential is
limited to, and how it was obtained (`via`: `session`, `api_key`, `personal_token` or `token`). For a session, the org
is the one the request names in the `x-core-platform-org` header, else the session's last-used org, and `null` when
the person can't enter either. For a credential, it's the credential's own org.

### Options

| Option | Default | Notes |
| --- | --- | --- |
| `selfSignUp` | `false` | Off, only invited or provisioned people get accounts. A social provider creates one only for an email it verified that has a pending invitation. Turn it on for hosted or trial installations |
| `socialProviders` | none | `google`, `linkedin` and `github` with `clientId` and `clientSecret`; and `microsoft` with those and `tenantId` (default `"common"`) |
| `signIn.methods` | email and every provider in `socialProviders` | The ways of signing in to offer, from `email`, `google`, `microsoft`, `linkedin` and `github` ("Sign-in methods" below) |
| `session` | `{ idleHours: 8, maxHours: 24 }` | A session ends after this long idle, and this long after sign-in however active |
| `trustedOrigins` | the base URL | Other origins allowed to call the browser endpoints and to make changes with a session cookie |
| `ipAddress` | trust `X-Forwarded-For` | Behind a proxy, name its header (`headers`) or the proxies to trust (`trustedProxies`), so per-source limits can't be bypassed with a forged header |
| `background` | none | Keeps work that finishes after the response alive, such as `waitUntil` on a serverless platform. Reset and verification emails are sent that way |
| `pages` | `/sign-in`, `/choose-org`, `/no-org`, `/verify-email` | Where `requireSession` sends people |
| `extensions` | none | Extensions from `defineExtension`. `createConsole` passes its own; set this only when you use auth without the console shell |

### Environment

The examples in this repository read these variables. `createCorePlatformAuth` itself takes its settings as options.

| Variable | Used by |
| --- | --- |
| `DATABASE_URL` | The console and the CLI |
| `CORE_PLATFORM_BASE_URL` | The console |
| `CORE_PLATFORM_AUTH_SECRET` | The console. It signs cookies and encrypts signing keys, so keep it stable and secret |
| `CORE_PLATFORM_MAIL_FILE` | `consoleMailer`, which also appends each email to this file as one JSON line |
| `CORE_PLATFORM_ALLOW_DEVELOPMENT_SECRETS` | A production build, which refuses the auth secrets and the installation key published in core-platform's compose files and examples unless this is `1`. Use it only for a local demonstration |
| `CORE_PLATFORM_ALLOW_CONSOLE_MAILER` | `consoleMailer` in a production build. It refuses to send there unless this is `1`, because it logs sign-in and reset links. Use it only for tests and local demos |

### Sign-in methods

Each installation chooses its ways of signing in: `email` (email and password), and the providers `google`,
`microsoft`, `linkedin` and `github`. In code, pass `signIn: { methods: [...] }` with each chosen provider's credentials in
`socialProviders`. A console reads them from the environment with `signInFromEnvironment()`, as the reference console
and its image do:

| Variable | |
| --- | --- |
| `CORE_PLATFORM_SIGN_IN_METHODS` | The methods, separated by commas, such as `email,google,microsoft`. Unset, email and every provider with credentials are on |
| `CORE_PLATFORM_GOOGLE_CLIENT_ID`, `CORE_PLATFORM_GOOGLE_CLIENT_SECRET` | Google |
| `CORE_PLATFORM_MICROSOFT_CLIENT_ID`, `CORE_PLATFORM_MICROSOFT_CLIENT_SECRET`, `CORE_PLATFORM_MICROSOFT_TENANT_ID` | Microsoft. The tenant defaults to `common` |
| `CORE_PLATFORM_LINKEDIN_CLIENT_ID`, `CORE_PLATFORM_LINKEDIN_CLIENT_SECRET` | LinkedIn |
| `CORE_PLATFORM_GITHUB_CLIENT_ID`, `CORE_PLATFORM_GITHUB_CLIENT_SECRET` | GitHub |

- **Refused at startup**, in one line naming what to set: no method at all, an unknown method, a chosen provider
  missing a credential, or a provider with only some of its settings. Credentials for a provider that isn't chosen are
  ignored, with a warning.
- **The sign-in screen** shows only the methods that are on. A provider that isn't on answers as if it weren't
  configured.
- **With email off**, the password routes (sign-in, sign-up, password reset and change) answer "not found" for every
  address, and the screens offer only the providers. Emails other than for passwords, such as invitations and
  verification, are still sent.
  - People who have a password sign in through a provider that verifies the same email, which links to their account.
  - Invited people open the invitation link and sign in with a provider that verifies the invited address. That
    creates their account, even with self sign-up off, and they accept the invitation as usual.
- **`CORE_PLATFORM_SIGN_IN_METHODS` set but empty** is refused like an empty list. Leave it unset for the default.
- **Changing the choice** changes no stored record. Sessions already made continue until they end.

### Social providers

Each installation registers its own application with each provider. The callback URL is
`<baseURL>/api/auth/callback/<provider>`:

- **Google**: Google Cloud console, OAuth client of type "Web application".
- **GitHub**: Settings, Developer settings, OAuth Apps. Ask for the `user:email` scope.
- **Microsoft**: Entra ID, App registrations. `tenantId: "common"` accepts work and personal accounts.
- **LinkedIn**: LinkedIn Developers. Create an app and add the "Sign In with LinkedIn using OpenID Connect" product.

A provider is trusted about an email address only when it says the address is verified. Otherwise it isn't linked to
an existing account, and no account is made for a new person: they're told to verify the address with the provider or
sign up another way. Anyone can register someone else's address with a provider that doesn't verify it, so an account
made from one would be theirs to use once the address's owner verified it. Google, GitHub and LinkedIn say whether
an address is verified. Microsoft does only when the token carries `email_verified`, `verified_primary_email` or
`verified_secondary_email`; add those optional claims to the app registration's token configuration, or new people
can't sign up through Microsoft.

## 2. Accounts, sessions and limits

- **Passwords**: 12 to 128 characters, not on a list of common passwords (checked offline), stored as a scrypt hash.
- **Links**: verification, reset and email-change links work once, expire in an hour, and stop working once a newer
  one is sent.
- **Enumeration**: sign-up, sign-in and reset answer the same way whether or not an email is registered.
- **Removed and suspended people** can't sign in. They get the same answer as a wrong password.
- **Sessions**: 8 hours idle (from 7 hours 45 minutes, because activity is recorded every 15 minutes) and 24 hours
  at most. Removing a person, their membership or their org ends access on the next request. People can list and
  end their own sessions through `/api/auth/list-sessions` and `/api/auth/revoke-session`.
- **Limits**: per source, Better Auth's limits (3 sign-ins in 10 seconds), kept in the database so they hold across
  instances, plus 5 password resets and 10 email verifications a minute. Per account, 10 failed sign-ins in 10 minutes
  lock that account for 15 minutes, from every source. Each attempt is counted before its password is checked, so
  attempts sent in parallel can't get past it. A production console without `ipAddress` warns once at startup,
  because per-source limits then trust `X-Forwarded-For`. The reference console and its image take the option from
  `CORE_PLATFORM_IP_HEADERS` or `CORE_PLATFORM_TRUSTED_PROXIES` (`ipAddressFromEnvironment`).
- **Timing**: an answer takes as long for a registered address as for one that isn't. A removed or suspended
  person's sign-in does the work of a password check before it's refused, and reset and verification emails are sent
  after the response, so the mail server's speed doesn't show. On a platform that stops work once the response is
  sent, pass `background` (such as `waitUntil`) so those emails still go out. A mail failure is logged, not returned.
- **Extensions**: an extension's sign-in provider sets rate limits only for its own paths, and its request hooks get
  copies of the request. That guards against mistakes; an extension is code that runs in the console, so install
  only ones you trust.
- **Audit**: every account event is recorded with kind `authentication`, and configuration and credential changes
  with kind `admin_change` ([audit.md](audit.md)). A failed sign-in for an unknown email stores an HMAC of it, never
  the email.

## 3. Sign-in requirements

A sign-in requirement says that people with a given email domain must sign in through a provider, such as single
sign-on, rather than with a password. core-platform keeps and enforces requirements itself. Single sign-on
([identity-providers.md](identity-providers.md)) and other extensions set them, and provide the ways to sign in that meet
them ([extensions.md](extensions.md)).

- **Refused for the domain**: password sign-in and password reset (answered with `SSO_REQUIRED` and, where a provider
  can say, an `ssoUrl`), social sign-in, the sign-in after email verification, and changing an email into or out of
  the domain.
- **Org entry**: switching into an org with requirements needs a session that meets one of them.
- **Personal tokens** in such an org follow the rule in section 4.
- **One org per domain**: a domain can be required by one org only.

While the console doesn't offer its provider, such as with single sign-on turned off, a requirement keeps refusing passwords for its domain, so nobody gets
in by a password the org ruled out. An installation operator can list and lift requirements. The CLI needs direct
database access, like `core-platform migrate`:

```bash
core-platform signin requirements list --org acme [--json]
core-platform signin requirements remove --org acme --domain acme.com --yes
```

`--org` takes a slug or an id. Without `--yes`, `remove` explains what lifting does and changes nothing. Lifting a
requirement is recorded in the audit log as `platform:signin:requirement-lifted`, with the operator CLI as the actor.

## 4. Keys, personal tokens and short-lived tokens

- **Service account keys** and **personal tokens** look like `acp_<8>_<32>`. Send them as
  `Authorization: Bearer acp_…`. Only a SHA-256 is stored. Personal tokens and service account keys expire within a
  year. Admins manage service accounts and their keys in the console ([keys.md](keys.md)), and each key is limited to
  600 requests a minute.
- **Personal tokens** are created by their owner on the Personal API tokens screen under Settings
  (`/settings/tokens` in a single-org console, `/{org}/settings/tokens` in a multi-org one). Operators can also create
  them with the CLI:

  ```bash
  core-platform auth token create --org acme --user ada@acme.com --name laptop --expires 90
  core-platform auth token list --user ada@acme.com
  core-platform auth token revoke --id <id>
  ```

  `--expires` is a whole number of days from 1 to 365.
- **Personal tokens in an org with sign-in requirements** can only be created from a session through the required
  provider, and stop working while their owner hasn't signed in through it in the last 30 days. The CLI can't create
  them for those orgs.
- **Short-lived tokens** last 15 minutes. Exchange a session, key or personal token for one, optionally limited to an
  App of the org:

  ```bash
  curl -X POST https://console.example.com/api/core-platform/v1/auth/token \
    -H "Authorization: Bearer acp_..." -H "Content-Type: application/json" -d '{"appId":"..."}'
  ```

  The answer is `{ "token": "…", "expiresAt": "…" }`. Each source may exchange 60 times a minute. A credential limited
  to one App can't ask for another App; that's not found.

  The token is an EdDSA JWT with these claims: `iss` and `aud` (the base URL), `sub`, `sub_type` (`user` or
  `service_account`), `org`, `app`, `modules` (the App's enabled modules), `via`, `iat`, `exp` and `jti`, and for a
  token exchanged for a key or a personal token, `cid`, the credential's id. The console refuses such a token as soon
  as its key is revoked, expired or past a rotation's overlap, its service account is disabled or removed, or its
  person is suspended, removed or no longer an active member of the token's org. Backends
  verifying it themselves accept it until `exp`, at most 15 minutes.

  The public keys are at `/api/core-platform/v1/auth/jwks`, with no credential. Cache them for up to 5 minutes, and
  refetch for an unknown `kid`. Signing keys rotate every 30 days, and retired keys stay published for 30 more.

### Verifying in Go

```go
import "github.com/avrik-ai/core-platform/go/auth"

verifier, err := auth.NewVerifier(ctx, auth.VerifierOptions{Issuer: "https://console.example.com"})
http.Handle("/api/", verifier.Middleware(apiHandler))

// In a handler:
claims, _ := auth.ClaimsFromContext(r.Context())
```

The verifier accepts EdDSA only, checks that issuer and audience equal `Issuer`, and allows at most 60 seconds of
clock difference (`ClockSkew`). It caches the keys and refreshes them every 10 minutes (`RefreshInterval`), keeping
the last good set if the platform is down. A token signed with a key it doesn't know triggers one rate-limited
refresh, so rotated keys verify at once. The middleware answers `401` for a missing or invalid token. The Go module
needs Go 1.26 or later.

### Verifying in Python

The Python SDK's `Verifier` makes the same checks, with the same key cache and rotation. `ServiceTokens` exchanges a
service account key for a short-lived token and refreshes it before it expires:

```python
from avrik_core_platform.auth import Verifier

verifier = Verifier(issuer="https://console.example.com")
claims = verifier.verify(request.headers["authorization"])  # raises Unauthenticated
```

See [python.md](python.md) for installing the SDK, its async variants and its framework integrations.

## 5. Tests

| Command | What it runs |
| --- | --- |
| `pnpm test:db tests/db/auth tests/db/extensions` | Integration tests against real Postgres, including sign-in requirements and a test sign-in provider |
| `pnpm auth-app` | The test app on port 3100, against `DATABASE_URL` |
| `pnpm test:auth-e2e` | The screens' end-to-end and accessibility tests against the test app |
| `cd go && go test ./...` | The Go verifier against fixtures the real signer wrote |
| `pnpm ci:local --only=go,python,auth-e2e` | The same in local CI, with the Python SDK against the same fixtures |

After a change to the claims, rewrite the token fixtures in `go/auth/testdata` with
`UPDATE_TOKEN_FIXTURES=1 pnpm test:db tests/db/auth/token-fixtures.test.ts`.
