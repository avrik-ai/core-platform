/**
 * The release guard for license keys (feature 009, plan "Risks", task T080). Until a maintainer adds Avrik's first
 * public key from `platform-ops` to go/licensing/keys.json and src/server/license/keys.ts, no production license key
 * verifies. This fails when the key set is empty and package.json's version isn't a prerelease, so a release can't go
 * out that way. Merging isn't blocked: only releases run it (docs/licensing.md, "Releases").
 *
 * It also fails when the Python package's copy of the key set differs from Go's (feature 010).
 *
 * Usage: node scripts/check-license-keys.ts
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

/** The Python package carries its own copy of the key set (feature 010); it must be go/licensing/keys.json's bytes. */
export function pythonKeysProblem(goKeys: string, pythonKeys: string): string | null {
  return goKeys === pythonKeys
    ? null
    : "python/src/avrik_core_platform/licensing/keys.json differs from go/licensing/keys.json. Copy it: cp go/licensing/keys.json python/src/avrik_core_platform/licensing/keys.json";
}

export function licenseKeysProblem(input: { keys: unknown[]; version: string }): string | null {
  const prerelease = /-/.test(input.version);
  if (input.keys.length > 0 || prerelease) return null;
  return `go/licensing/keys.json has no Avrik public key, and ${input.version} isn't a prerelease. Add Avrik's first public key from platform-ops to go/licensing/keys.json (and its copy in python/src/avrik_core_platform/licensing/keys.json) and src/server/license/keys.ts before releasing.`;
}

if (import.meta.main) {
  const goKeys = readFileSync(resolve(root, "go/licensing/keys.json"), "utf8");
  const keys = (JSON.parse(goKeys) as { keys: unknown[] }).keys;
  const { version } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { version: string };
  const pythonKeys = readFileSync(resolve(root, "python/src/avrik_core_platform/licensing/keys.json"), "utf8");
  const problem = pythonKeysProblem(goKeys, pythonKeys) ?? licenseKeysProblem({ keys, version });
  if (problem) {
    console.error(`check-license-keys: ${problem}`);
    process.exit(1);
  }
  console.log(`check-license-keys: ${keys.length} Avrik key(s); version ${version}`);
}
