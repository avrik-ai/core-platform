---
"@avrik-ai/core-platform": minor
---

Add orgs, users, teams and Apps to `@avrik-ai/core-platform/server` and their screens to `@avrik-ai/core-platform/platform`.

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
