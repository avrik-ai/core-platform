/**
 * Validates the packed tarball as a package consumer would see it, with publint and Are the Types Wrong.
 *
 * Usage: node scripts/check-package.ts
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const bin = (name: string) => join(root, "node_modules/.bin", name);

function run(command: string, args: string[]) {
  console.log(`\n$ ${command} ${args.join(" ")}`);
  return spawnSync(command, args, { cwd: root, stdio: "inherit" }).status ?? 1;
}

const work = mkdtempSync(join(tmpdir(), "core-platform-package-"));
let failed = false;
try {
  if (run("pnpm", ["pack", "--pack-destination", work]) !== 0) throw new Error("pnpm pack failed");
  const tarball = readdirSync(work).find((name) => name.endsWith(".tgz"));
  if (!tarball) throw new Error("pnpm pack produced no tarball");
  const path = join(work, tarball);
  failed = run(bin("publint"), [path, "--strict"]) !== 0;
  // This package ships TypeScript source for a bundler, which has no separate CommonJS or Node 10 form.
  failed =
    run(bin("attw"), [
      path,
      "--profile",
      "esm-only",
      "--ignore-rules",
      "no-resolution",
      "internal-resolution-error",
      "untyped-resolution",
    ]) !== 0 || failed;
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
