---
"@avrik-ai/core-platform": minor
---

Add the module system and the console shell. Any product becomes a console by giving its brand, a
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
