/**
 * Validates the packed tarball as a package consumer would see it: publint, Are the Types Wrong, the allowed
 * contents (tests/consumer/assert-package.ts), and a CLI that runs with no dependencies installed.
 *
 * Usage: node scripts/check-package.ts
 */

import { assertTarball } from "../tests/consumer/assert-package.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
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
  assertTarball(path);

  // The compiled CLI bundles its own dependencies, so it must start from the tarball alone (research R18).
  const extracted = join(work, "extracted");
  mkdirSync(extracted);
  spawnSync("tar", ["-xzf", path, "-C", extracted]);
  const cli = spawnSync("node", [join(extracted, "package/dist/cli.mjs"), "migrate", "--help"], { encoding: "utf8" });
  if (cli.status !== 2 || !cli.stderr.includes("core-platform migrate")) {
    console.error(`check-package: dist/cli.mjs didn't print usage from the tarball:\n${cli.stdout}${cli.stderr}`);
    failed = true;
  } else {
    console.log("check-package: dist/cli.mjs runs from the tarball with nothing else installed");
  }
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
