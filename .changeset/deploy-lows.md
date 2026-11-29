---
"@avrik-ai/core-platform": patch
---

Deployment hardening:

- A production console that uses `corePlatformPoolOptions` warns once at start when `DATABASE_URL` names a full host
  name with no `sslmode`, since the connection then isn't encrypted. `docs/database.md` says how to encrypt it.
- `core-platform migrate` and `migrate status` warn while the schema `core_platform_handover` exists. It holds single
  sign-on and provisioning tables from before those features left core-platform, with connection secrets and token
  hashes, and nothing manages it until an extension adopts them or you drop it.
- The image's and the product starter's base images are named by digest as well as tag.
- `docs/console.md` says the reference console and its image can't send email, and are for trying the platform out.
