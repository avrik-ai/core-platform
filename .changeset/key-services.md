---
"@avrik-ai/core-platform": minor
---

The installation key can be held wrapped by AWS KMS, Google Cloud KMS, Azure Key Vault or HashiCorp Vault Transit
(docs/security.md, "Keys in a cloud key service"). `core-platform trust init --key-service <service> --key <key>`
creates a key already wrapped, and `trust wrap` wraps an existing one. The wrapped value goes in the usual key setting
and names its key service, so nothing else is configured. The console and the CLI unwrap it once at startup, retrying
for 30 seconds, and nothing in the database changes. Each key service's SDK is an optional peer dependency;
Vault Transit needs none. `trust status` shows the key source, and `trust init --version` creates later versions for
rotation.
