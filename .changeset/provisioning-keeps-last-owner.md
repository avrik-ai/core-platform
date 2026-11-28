---
"@avrik-ai/core-platform": patch
---

Security: an extension's provisioning can no longer end the membership of an org's last Org Owner: `endMember` refuses
it with a `ProvisioningError`, as the console refuses removing them. Before, a provisioning connection could delete
the last owner's membership and roles, leaving nobody able to manage the org (docs/directory.md).
