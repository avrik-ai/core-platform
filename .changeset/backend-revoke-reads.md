---
"@avrik-ai/core-platform": patch
---

`core-platform trust backend revoke` now says what it doesn't do: a revoked backend can no longer report, but it can
still read what the console publishes, because every backend reads with the same bundle key. `docs/authz.md` says to
rotate the installation key, or remove the backend's database access, when its secrets may have leaked.
