# License texts for bundled packages

`dist/cli.mjs` bundles some packages' code, and their licenses ask that the license text travels with it.
`scripts/build-cli.ts` takes each text from the package's own LICENSE, COPYING or NOTICE files, or else from the
License section of its README. A package that ships neither has its text here, as `<package>.txt` (with `/` written
as `__`), copied from the package's repository at the bundled version:

| File | Source |
| --- | --- |
| `drizzle-orm.txt` | <https://github.com/drizzle-team/drizzle-orm/blob/0.45.4/LICENSE> |
