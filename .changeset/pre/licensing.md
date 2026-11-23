---
"@avrik-ai/core-platform": minor
---

Add licensing and paid module enablement.

- **License keys**: Ed25519-signed JWTs (`typ: avrik-license+jwt`), verified offline against Avrik's public keys,
  which the package carries. An Org Owner adds the org's key on Admin › General Settings › License and modules;
  operators install an installation-wide key with `core-platform license install`. Keys are verified again whenever
  the authorization snapshot is built, so a test-signed key never counts on a production build.
- **`verifyLicense(key, { module, orgId?, installationId?, now?, testKeys? })`** in `./server`, and
  `licensing.Verify(token, licensing.Options{...})` in the new Go package `github.com/avrik-ai/core-platform/go/licensing`,
  let a paid module check its own license. They give the same answer for every case in the shared fixtures.
  `licenseKeysFor(access)` and Go's `Authorizer.LicenseKeys(ctx, orgID)` return the keys covering an org.
- **Stages**: active, expiring (30 days before the end), grace (14 days by default), read-only (30 days by default:
  only reading actions) and locked, computed from the dates at decision time. No stage deletes or changes data, and
  renewing restores everything at once.
- **Seats and App limits** on paid modules: Org Owners assign seats on License and modules, and turning a paid module
  on past its App limit is refused with `limit` (`code: "app-limit"`). Seats never refuse invitations, roles or team changes, and a
  seat goes with its holder's membership. Free modules and platform features are never limited.
- **Billing grants**: `cp.licensing.grant()`, `revoke()` and `list()` for a billing system's own code, and
  `core-platform entitlements grant|revoke|list` for operators. Grants are repeatable upserts, independent of keys.
- **Notices**: `cp.licensing.sendNotices()`, run daily, emails Org Owners 30, 7 and 1 day before the end and when grace,
  read-only and locked begin, once each, in the console's brand. Org Owners see notices in the shell.
- **Screens**: `LicenseScreen`, `ModuleUnavailableScreen` (variants `upgrade`, `renew`, `no-seat` and `over-limit`;
  `ModuleNotIncludedScreen` stays as a deprecated alias), `ReadOnlyNotice` and `LicenseNotices`. `AccessProvider`'s
  module states gain `not-licensed`, `locked`, `read-only`, `no-seat` and `over-limit`; `not-entitled` is still
  accepted. Settings › Organization shows the plan and each paid module's stage.
- **Declarations**: `defineModule({ upgrade: { text, href, label } })` for paid modules, and `defineBrand`'s
  `links.sales`. `createConsole({ licensing: { keys: false } })` for hosted installs that take licenses from billing.
- **Authorization bundle** (format 1, additive): `actions[].level`, `licensing`, `licenseKeys` and
  `invalidLicenseKeys`. The gate in TypeScript, Go and Python adds the reasons `module-read-only`, `module-no-seat` and
  `module-over-limit`, and Go and Python now record the reason in decision records.
- **`./db`**: the tables `installation`, `licenses`, `module_seats` and `license_notices`, the columns
  `entitlements.grace_days`, `entitlements.read_only_days` and `apps.modules_enabled_at`, and the check
  `entitlements_limits_shape`. Migration `0018_licensing` is additive.
- Licensing refusals use the existing error codes, with `code` naming them: `limit` (429) with
  `code: "seat-limit"` or `"app-limit"`, and `managed` (409) with `code: "module-read-only"` or `"keys-disabled"`. A
  refused key is `invalid` with `reason`. No error code is added, so the API document stays additive.

**Upgrade notes**:

- Entitlements with an end date now get 14 days of grace and 30 days read-only before they lock, instead of being cut
  off at once. Set `grace_days` and `read_only_days` to 0 on a grant to keep the old behavior.
- The bundle's `entitlements[module]` now holds the read-only start instead of the end date. It still means "refuse
  after this", so Go and Python services built before this release keep full use through grace and refuse from
  read-only on, which is stricter, never looser.
- No production license key verifies until a maintainer adds Avrik's first public key from `platform-ops`; the
  release check `pnpm check:license-keys` refuses a non-prerelease version until then (docs/licensing.md).
