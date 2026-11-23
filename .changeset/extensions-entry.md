---
"@avrik-ai/core-platform": minor
---

Add `@avrik-ai/core-platform/extensions`: `defineExtension`, `extensionServices`, their errors and types, and the
provisioning API's types, without the console. An extension's one-off commands, such as its migrate command, can bundle
it on its own, with no React, Next.js or screens. `./server` still exports the same.
