/**
 * The release guard for license keys (feature 009, plan "Risks", task T080). Until a maintainer adds Avrik's first
 * public key from `platform-ops` to go/licensing/keys.json and src/server/license/keys.ts, no production license key
 * verifies. This fails when the key set is empty and package.json's version isn't a prerelease, so a release can't go
 * out that way. Merging isn't blocked: only releases run it (docs/licensing.md, "Releases").
 *
 * Usage: node scripts/check-license-keys.ts
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

export function licenseKeysProblem(input: { keys: unknown[]; version: string }): string | null {
  const prerelease = /-/.test(input.version);
  if (input.keys.length > 0 || prerelease) return null;
  return `go/licensing/keys.json has no Avrik public key, and ${input.version} isn't a prerelease. Add Avrik's first public key from platform-ops to go/licensing/keys.json and src/server/license/keys.ts before releasing.`;
}

if (import.meta.main) {
  const keys = (JSON.parse(readFileSync(resolve(root, "go/licensing/keys.json"), "utf8")) as { keys: unknown[] }).keys;
  const { version } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { version: string };
  const problem = licenseKeysProblem({ keys, version });
  if (problem) {
    console.error(`check-license-keys: ${problem}`);
    process.exit(1);
  }
  console.log(`check-license-keys: ${keys.length} Avrik key(s); version ${version}`);
}
