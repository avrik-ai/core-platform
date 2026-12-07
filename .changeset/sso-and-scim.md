---
"@avrik-ai/core-platform": minor
---

Single sign-on with OIDC and SAML, and SCIM provisioning of people and teams, are now part of core-platform, with no
license key. Add them to a console with `identityProviders()` from the new `@avrik-ai/core-platform/identity`, which needs
`@better-auth/sso` and `@better-auth/scim`. Both are optional: a console without the extension offers neither, and
`CORE_PLATFORM_SSO=off` and `CORE_PLATFORM_SCIM=off` turn each off in an installation. The console warns when it starts if
something still depends on a feature that's off, and `core-platform scim release` ends SCIM for an org without anyone
losing access. `core-platform scim reconcile` brings an org back in line with its directory. Run `core-platform migrate`
for the new tables. `docs/identity-providers.md` has the guide.
