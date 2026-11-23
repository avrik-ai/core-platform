---
"@avrik-ai/core-platform": minor
---

Single-org and multi-org installations. `directory.orgs.mode` (or `CORE_PLATFORM_ORG_MODE`) chooses the mode, and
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
