---
"@avrik-ai/core-platform": minor
---

Editions and extension points. Consoles take `extensions` beside `modules`: build-time packages admitted
only with a certificate signed by Avrik's keys, which can add sign-in providers, directory provisioning, permission
rule kinds, Admin pages, dashboards and API routes. Sign-in requirements now live in core-platform, keep refusing
password sign-in for their domains when no extension provides them, and an operator can list and lift them with
`core-platform signin requirements`. Enterprise SSO, domain verification, SCIM provisioning and the attribute, tag
and creator conditions leave core-platform before its first release; existing data is kept for the enterprise edition
to adopt.
