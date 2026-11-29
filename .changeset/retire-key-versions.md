---
"@avrik-ai/core-platform": minor
---

Security: an old installation key version can be retired from sealing. After a rotation the old version has to stay
in the keyring, for the audit log's earlier segments and for passwords, and until now any version in the keyring was
accepted for access records too: someone who had learned the old key could still seal a record with it.
`CORE_PLATFORM_SEAL_MIN_VERSION` (or `trust: { minSealVersion }`) sets the lowest version whose seals and signed
statements are accepted. `core-platform trust status` says when no access record is left below the current version
and names the value to set.
