/**
 * Compiles bin/cli.ts to dist/cli.mjs for the published package. Node won't strip TypeScript types under
 * node_modules, and installed packages have no postcss or culori of their own, so both are bundled in. So are
 * drizzle-orm, pg and uuid, which `./db` only lists as optional peers, so `npx core-platform migrate` needs nothing
 * else installed (research R18). Migrations aren't bundled: the CLI reads them from <package root>/src/db/migrations.
 */

import { build } from "esbuild";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

await build({
  entryPoints: [resolve(root, "bin/cli.ts")],
  outfile: resolve(root, "dist/cli.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  banner: {
    js: [
      "#!/usr/bin/env node",
      'import { createRequire as __createRequire } from "node:module";',
      "const require = __createRequire(import.meta.url);",
    ].join("\n"),
  },
  define: {
    __DEFAULT_THEME_CSS__: JSON.stringify(readFileSync(resolve(root, "src/ui/styles/globals.css"), "utf8")),
  },
  logLevel: "warning",
});
console.log("build-cli: wrote dist/cli.mjs");
