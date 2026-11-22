/**
 * Keeps core-platform free of its commercial edition (feature 012, FR-002, research R13, constitution Principle VI):
 * nothing here may depend on, import or name it, and the features it took over may not come back. It fails when:
 *
 * 1. a file under src/, bin/, scripts/, tests/, examples/, go/ or python/, or any package.json, names the enterprise
 *    edition or its package;
 * 2. a package.json lists the enterprise SSO or SCIM Better Auth plugins as a dependency of any kind;
 * 3. src/ holds the strings that came with those features: the "Sign in with SSO" button and the SCIM base path.
 *
 * Docs, specs, the constitution, README.md, CONTRIBUTING.md and CLAUDE.md may describe the editions, so they're not
 * checked. The names are assembled at run time, so this file doesn't trip itself.
 *
 * Usage: node scripts/check-editions.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

export type EditionFinding = { file: string; line: number; rule: string; match: string };

const EDITION = ["core-platform", "ee"].join("-");
const NAMES = [`@avrik-ai/${EDITION}`, EDITION];
const PLUGINS = ["@better-auth/sso", "@better-auth/scim"];
const REMOVED = [["Sign in with", "SSO"].join(" "), ["scim", "v2"].join("/")];

export const CHECKED_DIRECTORIES = ["src", "bin", "scripts", "tests", "examples", "go", "python"];
const SKIPPED = new Set([
  "node_modules",
  ".next",
  "dist",
  "coverage",
  ".tmp",
  "test-results",
  "playwright-report",
  ".venv",
  "__pycache__",
  ".pytest_cache",
  ".ruff_cache",
  ".mypy_cache",
]);
const TEXT = /\.(?:[cm]?[jt]sx?|json|md|ya?ml|toml|py|go|mod|sum|sql|css|html|txt|sh)$/;

/** The problems in one file, given its path relative to the repository root. */
export function scanFile(file: string, text: string): EditionFinding[] {
  const findings: EditionFinding[] = [];
  const isManifest = file === "package.json" || file.endsWith(`${sep}package.json`) || file.endsWith("/package.json");
  const inSource = file.startsWith(`src${sep}`) || file.startsWith("src/");
  text.split("\n").forEach((line, index) => {
    const at = { file, line: index + 1 };
    for (const name of NAMES) {
      if (line.includes(name)) {
        findings.push({ ...at, rule: "names the enterprise edition", match: name });
        break;
      }
    }
    if (isManifest) {
      for (const plugin of PLUGINS) {
        if (line.includes(`"${plugin}"`))
          findings.push({ ...at, rule: "depends on an enterprise plugin", match: plugin });
      }
    }
    if (inSource) {
      for (const removed of REMOVED) {
        if (line.includes(removed)) findings.push({ ...at, rule: "brings back an enterprise feature", match: removed });
      }
    }
  });
  return findings;
}

function walk(root: string, directory: string, files: string[]) {
  for (const entry of readdirSync(directory)) {
    if (SKIPPED.has(entry)) continue;
    const path = join(directory, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) walk(root, path, files);
    else if (TEXT.test(entry)) files.push(relative(root, path));
  }
}

/** Every finding in the repository at `root`. */
export function checkEditions(root: string): EditionFinding[] {
  const files: string[] = ["package.json"];
  for (const directory of CHECKED_DIRECTORIES) {
    if (existsSync(join(root, directory))) walk(root, join(root, directory), files);
  }
  return files.flatMap((file) => scanFile(file, readFileSync(join(root, file), "utf8")));
}

function main() {
  const findings = checkEditions(resolve(import.meta.dirname, ".."));
  if (findings.length > 0) {
    console.error(
      "check-editions: core-platform must stay free of its commercial edition (constitution Principle VI):",
    );
    for (const finding of findings) {
      console.error(`  ${finding.file}:${finding.line}: ${finding.rule}: ${finding.match}`);
    }
    process.exit(1);
  }
  console.log("check-editions: nothing names, imports or depends on the enterprise edition");
}

if (import.meta.main) main();
