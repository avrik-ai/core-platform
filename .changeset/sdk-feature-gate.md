---
"@avrik-ai/core-platform": patch
---

The Go and Python authorizers apply an extension action's license gate as the console does: changing what a licensed
feature set up needs the license, and reading or removing it doesn't. Before, the backends didn't read the bundle's
`extensionActions` and gated these actions as an ordinary module's.
