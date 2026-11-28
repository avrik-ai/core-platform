---
"@avrik-ai/core-platform": patch
---

Security: a production console refuses the installation key and the auth secrets published in core-platform's own
compose files and examples, which anyone can read. Before, a deployment copied from them with one value missed ran on
a key anyone could use to forge sealed records. The compose files set `CORE_PLATFORM_ALLOW_DEVELOPMENT_SECRETS=1`,
which accepts them for a local demonstration (docs/security.md).
