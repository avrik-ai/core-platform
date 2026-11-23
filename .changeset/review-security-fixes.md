---
"@avrik-ai/core-platform": patch
---

Fix six security issues a pre-launch review found.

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
