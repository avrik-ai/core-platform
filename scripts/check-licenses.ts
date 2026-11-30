/**
 * Checks every installed dependency's license against the allow-list, and keeps the dependency section of
 * THIRD_PARTY_NOTICES.md in step with the package's runtime dependencies and the packages bundled into dist/cli.mjs,
 * with their license texts (feature 008, FR-037, research R19). Also
 * fails when the README stops pointing contributors to CONTRIBUTING.md, or CONTRIBUTING.md stops requiring a DCO
 * sign-off (constitution 2.0.0, Development Workflow › Contribution).
 *
 * Usage: node scripts/check-licenses.ts [--write]
 */

import { bundledPackages } from "./build-cli.ts";
import { GO_MODULES } from "./go-modules.ts";
import { exceptions, licenseAllowed, noticesSection, type PackageLicense, withSection } from "./licenses.ts";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const write = process.argv.includes("--write");

type Listing = Record<string, { name: string; versions: string[]; license: string }[]>;

function list(prod: boolean): PackageLicense[] {
  const result = spawnSync("pnpm", ["licenses", "list", "--json", ...(prod ? ["--prod"] : [])], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`pnpm licenses list failed: ${result.stderr}`);
  const listing = JSON.parse(result.stdout) as Listing;
  return Object.entries(listing).flatMap(([license, packages]) =>
    packages.flatMap((entry) => entry.versions.map((version) => ({ name: entry.name, version, license }))),
  );
}

const problems: string[] = [];
const allowed = exceptions(root);
for (const entry of list(false)) {
  if (!licenseAllowed(entry.name, entry.license, allowed)) {
    problems.push(`${entry.name}@${entry.version}: "${entry.license}" isn't allowed (scripts/license-allow-list.json)`);
  }
}

const noticesPath = resolve(root, "THIRD_PARTY_NOTICES.md");
const notices = readFileSync(noticesPath, "utf8");
const bundled = await bundledPackages();
for (const entry of bundled) {
  if (entry.texts.length === 0) {
    problems.push(
      `${entry.name}@${entry.version} is bundled into dist/cli.mjs but ships no license file to keep with it`,
    );
  }
}
const expected = withSection(notices, noticesSection(list(true), bundled));
if (expected !== notices) {
  if (write) writeFileSync(noticesPath, expected);
  else
    problems.push(
      "THIRD_PARTY_NOTICES.md's dependency section is out of date. Run: node scripts/check-licenses.ts --write",
    );
}

// Each published module carries the license: a Go module's zip holds only its own folder, and the wheel only python/.
const license = readFileSync(resolve(root, "LICENSE"), "utf8");
for (const folder of [...GO_MODULES, "python"]) {
  const copy = resolve(root, folder, "LICENSE");
  if (!existsSync(copy) || readFileSync(copy, "utf8") !== license) {
    problems.push(`${folder}/LICENSE must be a copy of LICENSE, since that module is published on its own`);
  }
}

const readme = readFileSync(resolve(root, "README.md"), "utf8");
if (!/\(CONTRIBUTING\.md\)/.test(readme)) {
  problems.push("README.md must link to CONTRIBUTING.md (constitution, Development Workflow › Contribution)");
}
const contributing = existsSync(resolve(root, "CONTRIBUTING.md"))
  ? readFileSync(resolve(root, "CONTRIBUTING.md"), "utf8")
  : "";
if (!/Signed-off-by/.test(contributing)) {
  problems.push(
    "CONTRIBUTING.md must require a DCO sign-off on every commit (constitution, Development Workflow › Contribution)",
  );
}

if (problems.length > 0) {
  console.error(`check-licenses:\n${problems.map((problem) => `  ${problem}`).join("\n")}`);
  process.exit(1);
}
console.log("check-licenses: every license is allowed, and the notices are up to date");
