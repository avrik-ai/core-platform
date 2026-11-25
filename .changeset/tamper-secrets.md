---
"@avrik-ai/core-platform": minor
---

A copy of the database reveals no passwords or policies (docs/security.md).

- Passwords are run through a keyed hash under the installation key before scrypt, so a copy of the database can't
  test any password, even a common one. A password stored before this upgrade keeps working until 90 days after
  `core-platform trust upgrade`, and its owner's next sign-in stores it in the keyed form; after the deadline only a
  password reset helps. `core-platform trust status` counts the ones left.
- Policy text is stored encrypted, bound to its own record, so a copy shows none of it and a policy copied to another
  record doesn't decrypt there. `core-platform trust upgrade` encrypts policies stored before, on an installation
  that's already protected too.
