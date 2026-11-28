---
"@avrik-ai/core-platform": patch
---

Security: the compose files publish the console, playground and example backend on this machine only (`127.0.0.1`),
not on every network interface: the stack signs in a seeded admin with a published password. The product starter's
ignore files now cover the development installation key folder, so it can't be committed or copied into its image.
