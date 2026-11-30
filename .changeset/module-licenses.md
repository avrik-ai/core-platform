---
"@avrik-ai/core-platform": patch
---

The Go key-service modules (`go/keyservice/awskms`, `gcpkms` and `azurekv`) carry the license. Each is published as
its own Go module, whose download holds only its own folder, so they shipped without it. `check:licenses` fails when
a published module's `LICENSE` differs from the repository's. The license's Licensed Work names the Go modules, and
the package description says what core-platform is.

Two error messages no longer end with an internal requirement reference: `createCorePlatformAuth`'s refusal of an
`http` `baseURL` outside local development, and `AuditWriteError`'s.
