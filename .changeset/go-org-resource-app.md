---
"@avrik-ai/core-platform": patch
---

Security: the Go authorizer ignores an `AppID` given with a `platform::Org` resource, and the Go and Python authorizers
place a `platform::App` in itself whatever `AppID` was given, as the console does. Before, a Go backend that passed an
App with the org let roles assigned only in that App decide an org-level action that the console would deny.
