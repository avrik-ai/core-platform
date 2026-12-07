/**
 * Checks a packed tarball and a built consumer (FR-003, FR-004, FR-033, FR-035, research R5).
 *
 * Usage: node tests/consumer/assert-package.ts <tarball> [built-consumer-directory]
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const FORBIDDEN_PATHS = [
  /^package\/app\//,
  /^package\/tests\//,
  /^package\/src\/tools\//,
  /^package\/src\/ui\/catalog\//,
  // The Go verifier ships as its own module (github.com/avrik-ai/core-platform/go).
  /^package\/go\//,
  // The examples, including the product starter (feature 008), are copied, never installed.
  /^package\/examples\//,
];
const ALLOWED_EXPORTS = [
  "./ui",
  "./ui/styles.css",
  "./platform",
  "./server",
  "./extensions",
  "./identity",
  "./db",
  "./api",
  "./package.json",
];

export function assertTarball(tarball: string) {
  const files = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" }).trim().split("\n");
  const forbidden = files.filter((file) => FORBIDDEN_PATHS.some((pattern) => pattern.test(file)));
  if (forbidden.length > 0) throw new Error(`Tarball contains files it shouldn't:\n${forbidden.join("\n")}`);

  for (const required of ["package/LICENSE", "package/THIRD_PARTY_NOTICES.md", "package/src/ui/index.ts"]) {
    if (!files.includes(required)) throw new Error(`Tarball is missing ${required}`);
  }

  // The CLI reads migrations from the package, so the journal and every migration it lists must ship (research R7).
  const journal = JSON.parse(
    execFileSync("tar", ["-xzOf", tarball, "package/src/db/migrations/meta/_journal.json"], { encoding: "utf8" }),
  ) as { entries: { tag: string }[] };
  for (const required of [
    "package/dist/cli.mjs",
    ...journal.entries.map((entry) => `package/src/db/migrations/${entry.tag}.sql`),
  ]) {
    if (!files.includes(required)) throw new Error(`Tarball is missing ${required}`);
  }

  const manifest = JSON.parse(execFileSync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" }));
  const unexpected = Object.keys(manifest.exports).filter((subpath) => !ALLOWED_EXPORTS.includes(subpath));
  if (unexpected.length > 0) throw new Error(`Unexpected exports, which could expose reference screens: ${unexpected}`);

  const mentionsScreens = files.filter((file) => /screens?\//.test(file));
  if (mentionsScreens.length > 0) throw new Error(`Tarball contains screens: ${mentionsScreens.join(", ")}`);
  console.log(`assert-package: tarball has ${files.length} files and only the allowed contents`);
}

export function assertTreeShaking(consumer: string) {
  const manifest = (page: string) =>
    readFileSync(join(consumer, ".next/server/app", page, "page_client-reference-manifest.js"), "utf8");
  const onlyButton = manifest("only-button");
  for (const unrelated of ["components/dialog", "components/chart", "recharts"]) {
    if (onlyButton.includes(unrelated)) throw new Error(`The only-button page's client manifest includes ${unrelated}`);
  }
  console.log("assert-package: a page using only Button has no dialog or recharts in its client manifest");
}

/** No browser chunk contains the policy engine (FR-016, research R2): authorization runs only on the server. */
export function assertNoCedarInBrowser(consumer: string) {
  const offending: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (
        entry.name.endsWith(".wasm") ||
        /cedar[-_]wasm|cedar_policy|isAuthorized/.test(readFileSync(path, "utf8"))
      ) {
        offending.push(path);
      }
    }
  };
  walk(join(consumer, ".next/static"));
  if (offending.length > 0) throw new Error(`Browser chunks include the policy engine:\n${offending.join("\n")}`);
  console.log("assert-package: no browser chunk includes cedar-wasm");
}

/**
 * A client component importing ./platform must not pull server-only into the browser (feature 007, T087). Next.js
 * fails such a build already; this also catches a chunk that bundles the module some other way.
 */
export function assertNoServerOnlyInBrowser(consumer: string) {
  const offending: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (readFileSync(path, "utf8").includes("cannot be imported from a Client Component module")) {
        offending.push(path);
      }
    }
  };
  walk(join(consumer, ".next/static"));
  if (offending.length > 0) throw new Error(`Browser chunks include server-only:\n${offending.join("\n")}`);
  console.log("assert-package: no browser chunk includes server-only");
}

if (import.meta.main) {
  const [tarball, consumer] = process.argv.slice(2);
  if (!tarball) throw new Error("Usage: assert-package.ts <tarball> [built-consumer-directory]");
  assertTarball(tarball);
  if (consumer) assertTreeShaking(consumer);
}
