---
"@avrik-ai/core-platform": minor
---

Backends' secrets can be held wrapped by a cloud key service (docs/authz.md, "Wrapped secrets"):
`core-platform trust backend add --key-service <service> --key <key>` prints them wrapped, bound to the backend, and
`trust backend secrets <name>` prints them again, for a rotation or another key service. Go backends unwrap them with
`trust.EnvSecretsWith` and the modules `go/keyservice/awskms`, `gcpkms` and `azurekv`; Vault Transit is built in.
Python's `trust.env_secrets()` unwraps them with the extras `aws`, `gcp` and `azure`. Backends unwrap at startup,
straight from the key service, and never receive the installation key.
