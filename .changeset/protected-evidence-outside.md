---
"@avrik-ai/core-platform": patch
---

Security: a console's own record of what it has seen of the database, kept in its state folder, now counts as
evidence that the installation was protected. Someone with owner access to the database could remove every trace of
protection there, recorded key versions included, so that `core-platform trust upgrade` treated it as a new
installation and sealed whatever was there. On an instance that has run against the installation, the upgrade now
refuses as it does when only the record of protection is cleared (docs/security.md, section 1).
