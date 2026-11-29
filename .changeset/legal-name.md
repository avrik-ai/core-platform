---
"@avrik-ai/core-platform": patch
---

The licensor and copyright holder is ModelX AI, Inc., which offers core-platform under its Avrik AI brand. The
license, the notices and the package and Python metadata name it, in place of "Avrik AI, Inc.", which 0.1.0's tags
named. `pnpm release` pushes the `vX.Y.Z` tag on its own, so GitHub starts the release workflow; it starts none for a
push of more than three tags, which is why 0.1.0 was never published to npm or PyPI.

`THIRD_PARTY_NOTICES.md` now lists the packages bundled into the `core-platform` command (`dist/cli.mjs`) with their
license texts and notices, which travel with their code, and credits shadcn/ui for the components in
`src/ui/components/`.
