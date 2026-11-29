# Licensing

This page covers the platform's license-key feature: how a product's paid modules are licensed inside a console. It
isn't about the license of this repository, which is in [LICENSING.md](../LICENSING.md).

Paid modules need a license. An org gets one from a license key, from the installation's key, or from a billing grant.
Free modules and every feature of core-platform, the source-available edition, work with no license at all. Features
of the commercial edition, core-platform-ee, need one the same way paid modules do ([editions.md](editions.md)). This
page covers:

- what customers do;
- what operators and billing systems do;
- what module authors do;
- how releases are guarded.

## 1. For customers

### License keys

A license key is a signed text that the product's vendor sends. It names one org or one installation, the modules it covers with
any seat and App limits, and its start and end dates. Keys are checked inside the console, with no network access, so
they work in air-gapped installs.

- **The org's key**: an Org Owner or Org Admin opens **Admin › General Settings › License and modules**, pastes the
  key, and chooses **Add key**. Adding another key replaces it. **Remove key** removes only the org's key. The page
  needs `platform:license:manage`.
- **The installation's key** covers every org in the installation. An operator installs it:

  ```sh
  pnpm core-platform license install --file license.txt
  pnpm core-platform license show      # the installation id and each key's summary, never the key itself
  pnpm core-platform license remove
  ```

  Each command takes `--database-url <url>`, which defaults to `DATABASE_URL`.

To get a key, send the vendor the **org id** or the **installation id**. License and modules shows both, each with a copy
button, and `core-platform license show` prints the installation id.

A key is refused with its reason:

| Reason | Meaning |
| --- | --- |
| `malformed` | Not a license key, or part of it is missing |
| `unknown-signer` | Not signed by a key the product trusts, or a test key this console doesn't accept |
| `invalid-signature` | Changed since it was issued |
| `wrong-scope` | For another org or installation |
| `not-yet-valid` | Its start is more than 5 minutes away |
| `ended` | Past its read-only period |

### Stages

Each paid module's stage is computed from its end date at the moment it's used. Nothing waits for a scheduled job.

| Stage | From | The module |
| --- | --- | --- |
| Active | The start | Works fully |
| Expiring | 30 days before the end | Works fully. People who manage the license see a notice, and Org Owners get emails |
| Grace | The end | Works fully, for 14 days unless the key or grant says otherwise |
| Read-only | The end of grace | Opens, and only reading actions work, for 30 days unless the key or grant says otherwise |
| Locked | The end of read-only | Shows a renewal screen |

- **No data is deleted** at any stage. Adding a renewed key or grant restores the module at once.
- A key or grant may set grace and read-only lengths of 0 to 365 days.
- How each stage gates the module's actions is in [authz.md](authz.md), "Paid modules".

### Seats and App limits

A module's license may limit seats, Apps or both. A missing limit means unlimited.

- **Seats**: each person needs a seat as well as a role to use the module, Org Owners and Org Admins included. Service
  accounts never need one.
  - People who manage the license assign and release seats on License and modules. Assigning past the limit is
    refused with `limit` (`code: "seat-limit"`).
  - The screen also lists who holds the module's roles but has no seat.
  - A seat goes when its holder leaves or is removed from the org.
  - Seats never refuse an invitation, a role assignment or a team change.
- **Apps**: turning the module on in more Apps than the limit is refused with `limit` (`code: "app-limit"`). Creating
  Apps, and turning on free modules, are never limited.
- **Lowered limits**: when a new key lowers a limit below current use, the earliest-assigned seats and the Apps that
  turned the module on earliest keep it. The others show an over-the-limit screen until seats are released or the
  module is turned off elsewhere.

Settings › Organization shows every member the org's plan and each paid module's stage and end date, never who holds
seats.

## 2. For operators and billing systems

### Billing grants

Hosted installs grant modules from their billing system. A grant is independent of any key: removing a key never
touches a grant, and revoking a grant never touches a key. When several sources cover a module, it's as usable as its
most usable source, and each limit is the highest among the sources that haven't locked.

From code, with the console's `cp`:

```ts
import { cp } from "./console";

await cp.licensing.grant({
  orgId,
  moduleId: "reports",
  limits: { seats: 25, apps: 3 },
  endsAt: new Date("2027-12-31"),
  graceDays: 14,
  readOnlyDays: 30,
});
await cp.licensing.revoke({ orgId, moduleId: "reports" });
const grants = await cp.licensing.list({ orgId });
const installationId = await cp.licensing.installationId();
```

- `grant` is an upsert by org and module, so a duplicate billing event changes nothing and records nothing.
- It refuses, with `invalid`:
  - a module this console doesn't include;
  - limits that aren't positive integers;
  - lengths outside 0 to 365;
  - an end date in the past.
- Every change is audited as `entitlement.granted`, `entitlement.changed` or `entitlement.revoked`, with the actor
  `system`.

From the CLI, which checks module ids against the module registry:

```sh
pnpm core-platform entitlements grant --org acme --module reports --seats 25 --ends 2027-12-31
pnpm core-platform entitlements list --org acme
pnpm core-platform entitlements revoke --org acme --module reports
```

- `grant` takes `--org <id or slug>` and `--module <id>`, and optionally `--seats <n>`, `--apps <n>`,
  `--ends <ISO date>`, `--grace-days <n>` and `--read-only-days <n>`.
- `list` lists every org's grants without `--org`.
- Each command takes `--database-url <url>`, which defaults to `DATABASE_URL`.

Hosted installs that take licenses only from billing turn the key controls off:

```ts
createConsole({ /* ... */ licensing: { keys: false } });
```

The console then hides the key controls and refuses key changes with `managed` (`code: "keys-disabled"`).

### Notice emails

Org Owners get emails at these points:

- 30, 7 and 1 day before the end;
- when grace begins;
- when read-only begins;
- when the module locks.

Each email goes once, however often the run repeats and however many consoles share the database. A run sends only the
latest notice that's due, so an install that was offline for a week doesn't get every missed warning. Each stage
change from expiring onward is audited once, as `license.stage_changed`.

Run `cp.licensing.sendNotices()` daily from your scheduler. It returns `{ sent, failed }`. For example, a route your
cron calls with a secret of your own:

```ts
// app/api/cron/license-notices/route.ts
import { cp } from "../../../../console";

export async function POST(request: Request) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response(null, { status: 401 });
  }
  return Response.json(await cp.licensing.sendNotices());
}
```

Or call `cp.licensing.sendNotices()` from a scheduled Lambda that imports the same console module. A failed send is
audited as `license.notice_failed` and retried on the next run. A run that stops after claiming a notice, before
sending it, leaves it to the next run more than 30 minutes later.

## 3. For module authors

### The upgrade screen

A paid module says how to get it:

```ts
import { defineModule } from "@avrik-ai/core-platform/platform";
import { defineAppModule } from "@avrik-ai/core-platform/server";

defineModule({
  // ...
  app: defineAppModule({ id: "reports", label: "Reports", description: "...", license: { required: true } }),
  upgrade: { text: "Reports shows how each App is used.", href: "https://example.com/reports", label: "See plans" },
});
```

- **Where the link goes**: without `href`, the brand's `links.sales` (an https URL) is used. Without either, the screen
  tells people to ask their org's admins.
- **Who sees "Manage license"**: people who manage the license also get a link to License and modules.
- **Where the screen shows**: the platform shows it on the module's pages, dashboard, Admin items and App settings tab,
  and refuses every one of its actions. No module code runs.

The example Reports module in [examples/modules/reports](../examples/modules/reports/) is a paid module.

### Checking the license in a module's own code

The platform's gate already applies the license to every action, in all three runtimes ([authz.md](authz.md)). A paid
module's own private code can also check it, with the keys the product passed to its console:

```ts
import { licenseKeysFor, verifyLicense } from "@avrik-ai/core-platform/server";

const [key] = await licenseKeysFor(access); // the org's key and the installation's key
const check = key ? await verifyLicense(key, { module: "reports", orgId: access.identity.orgId ?? undefined }) : null;
if (!check?.licensed) throw new Error("Reports isn't licensed");
// check.stage, check.endsAt, check.nextStageAt, check.limits, check.edition
```

A refused check has `licensed: false` and a `reason`: one of the reasons in [License keys](#license-keys), or
`module-not-covered` for a key that doesn't cover the module.

In Go, a service reads the keys from the authorization bundle and checks them with
`github.com/avrik-ai/core-platform/go/licensing`:

```go
keys, _ := authorizer.LicenseKeys(ctx, orgID)
for _, key := range keys {
    // productKeys: the product's JWK set, parsed with jwk.Parse.
    if check := licensing.Verify(key, licensing.Options{Module: "reports", OrgID: orgID, Keys: productKeys}); check.Licensed {
        // check.Stage, check.EndsAt, check.Seats, check.Apps
    }
}
```

In Python, `avrik_core_platform.licensing.verify` does the same with the keys from `Authorizer.license_keys`, and the
product's public keys in `keys=` ([python.md](python.md)). Go and Python have no console, so their services pass the
product's public keys themselves, as `Keys` and `keys=`; `verifyLicense` takes them as `publicKeys` in a process
without a console.

All three are pure functions: no network and no database. All give the same answer for every case in
[go/licensing/testdata/fixtures.json](../go/licensing/testdata/fixtures.json).

### Test keys

No signing key, test or real, is ever in this repository.

- **Tests** sign keys with `tests/support/license-signer.ts`, which makes a key pair in memory.
  `UPDATE_LICENSE_FIXTURES=1 pnpm test tests/unit/license/fixtures.test.ts` regenerates the shared fixtures with a
  fresh pair, keeping only the public key.
- **Development**: `pnpm example:license` keeps a key pair in `~/.config/core-platform/license-dev.json`, outside the
  repository, and refuses to run in production:

  ```sh
  eval "$(pnpm --silent example:license env)"       # exports CORE_PLATFORM_LICENSE_TEST_KEYS
  pnpm console
  pnpm example:license sign --org demo --module reports --seats 5 --ends 2027-01-01
  pnpm example:license notices                       # runs sendNotices() once
  ```

  `sign` also takes `--apps`, `--starts`, `--grace-days`, `--read-only-days`, and `--installation` for an
  installation key.

- **Where test keys count**: the console accepts `CORE_PLATFORM_LICENSE_TEST_KEYS`, a JWK set of Ed25519 public keys
  as JSON, only when `NODE_ENV !== "production"`, or with `CORE_PLATFORM_ALLOW_TEST_LICENSES=1` for end-to-end tests of
  a production build. `verifyLicense` never reads it; pass `testKeys` explicitly instead. Test key ids start with
  `test-`, and License and modules labels keys they signed as test licenses.

## 4. The product's public keys

core-platform verifies license keys but carries no keys of its own, and issues none. Each product has its own Ed25519
key pair: the vendor keeps the private key, outside every repository, and signs the product's license keys with it.
The product passes the public key to its console:

```ts
import publicKeys from "./license-public-keys.json"; // { "keys": [{ "kty": "OKP", "crv": "Ed25519", "x": "...", "kid": "..." }] }

export const cp = createConsole({
  // ...
  licensing: { publicKeys },
});
```

- **Without public keys**, no license key verifies: free modules and every core-platform feature work, and paid
  modules are licensed only by billing grants.
- **Extensions** bring their own: an extension's `licensing.publicKeys` sign the license keys for its feature. Every
  trusted key verifies any license key, so a product and its extensions should be signed by the same vendor.
- **The operator CLI** has no console, so `core-platform license` and `core-platform org` read the public keys from
  `CORE_PLATFORM_LICENSE_PUBLIC_KEYS`, the same JWK set as JSON. Without it, `license install` refuses every key with
  `unknown-signer`.
- **Go and Python services** pass the same set as `Keys` and `keys=` (section 3).
- **Adding keys**: add a new key beside the old one, so keys signed earlier keep working, and remove the old one only
  when no license key it signed is still in use. A key id is trusted with one key: passing a different key under an id
  already trusted throws.
- **Key ids** never start with `test-`, which is kept for test keys.
- **Generating a key pair**, once per product, on the vendor's machine and outside every repository:

  ```sh
  node -e '
  const { generateKeyPairSync } = require("node:crypto");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const kid = process.argv[1];
  require("node:fs").writeFileSync(kid + ".private.jwk.json", JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid }), { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ keys: [{ ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "EdDSA" }] }));
  ' my-product-1
  ```

  It prints the public JWK set to commit with the product, and writes the private key to a file that only you can read.
  Keep that file in a password manager or a key service.
