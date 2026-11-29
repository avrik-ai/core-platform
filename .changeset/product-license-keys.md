---
"@avrik-ai/core-platform": minor
---

Breaking (before 1.0): core-platform no longer carries license public keys. Each product passes its own, and the
console verifies license keys with those.

- **Console**: `createConsole({ licensing: { publicKeys } })` takes the product's JWK set of Ed25519 public keys.
  Without it, no license key verifies, and paid modules are licensed only by billing grants.
- **Extensions**: an extension declares `licensing: { feature, publicKeys }` in `defineExtension`. The extension
  certificate and the `certificate` field are gone: a product chooses its extensions by passing them to
  `createConsole`. `ExtensionCertificate` is no longer exported.
- **`verifyLicense`** accepts the keys the console trusts, and takes `publicKeys` in a process without a console.
- **Go and Python**: `licensing.Options.Keys` and `verify(..., keys=)` take the product's keys. `licensing.AvrikKeys()`
  and `AVRIK_KEYS` are removed, with the embedded `keys.json`.
- **CLI**: `core-platform license` and `core-platform org` read the product's keys from
  `CORE_PLATFORM_LICENSE_PUBLIC_KEYS`, the same JWK set as JSON.
- **Releases**: `pnpm check:license-keys` is removed; a release no longer needs a key.

`docs/licensing.md` section 4 shows how to generate a product's key pair and pass its public key.
