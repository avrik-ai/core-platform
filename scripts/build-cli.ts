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
// `--outfile <path>` writes elsewhere, so tests can build without racing over dist/cli.mjs.
const outfileFlag = process.argv.indexOf("--outfile");
const outfile = outfileFlag === -1 ? resolve(root, "dist/cli.mjs") : resolve(process.argv[outfileFlag + 1] ?? "");

await build({
  entryPoints: [resolve(root, "bin/cli.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  // `./server` modules import "server-only", which throws outside React Server Components unless this condition picks
  // its empty build. The CLI runs on the server, so the marker doesn't apply.
  conditions: ["react-server"],
  // cedar-wasm loads its .wasm file from beside its own code, so it stays an installed package (004 research R2).
  external: ["@cedar-policy/cedar-wasm"],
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
console.log(`build-cli: wrote ${outfile}`);
