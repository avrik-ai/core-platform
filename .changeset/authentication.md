---
"@avrik-ai/core-platform": minor
---

Add authentication to `@avrik-ai/core-platform/server` and its screens to `@avrik-ai/core-platform/platform`.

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
