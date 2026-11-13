/**
 * Keeps python/pyproject.toml's version equal to package.json's (feature 010, research R19): the Python package is
 * released with the same version as the npm package and the Go module. python/uv.lock records the package's own
 * version too, so it's kept in step, and `uv sync --locked` still passes after a release. The release's version step
 * runs this; `pnpm check` runs it with --check.
 *
 * Usage: node scripts/sync-python-version.ts [--check]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const pyprojectPath = resolve(root, "python/pyproject.toml");
const lockPath = resolve(root, "python/uv.lock");

const LOCK_ENTRY =
  /(\[\[package\]\]\nname = "avrik-core-platform"\nversion = ")([^"]*)("\nsource = \{ editable = "\." \})/;

/** The version uv.lock records for the package itself, or null. */
export function lockVersion(lock: string): string | null {
  return LOCK_ENTRY.exec(lock)?.[2] ?? null;
}

/** uv.lock with the package's own version set to `version`. */
export function withLockVersion(lock: string, version: string): string {
  if (!LOCK_ENTRY.test(lock)) throw new Error("python/uv.lock has no entry for avrik-core-platform");
  return lock.replace(LOCK_ENTRY, `$1${version}$3`);
}

const VERSION_LINE = /^version = "([^"]*)"$/m;

/** The `[project]` table's version, or null when it can't be found. */
export function pyprojectVersion(pyproject: string): string | null {
  return projectTable(pyproject)?.match(VERSION_LINE)?.[1] ?? null;
}

/** The pyproject text with its `[project]` version set to `version`. */
export function withPyprojectVersion(pyproject: string, version: string): string {
  const table = projectTable(pyproject);
  if (table === null || !VERSION_LINE.test(table)) {
    throw new Error("python/pyproject.toml has no version line in its [project] table");
  }
  const start = pyproject.indexOf(table);
  return (
    pyproject.slice(0, start) +
    table.replace(VERSION_LINE, `version = "${version}"`) +
    pyproject.slice(start + table.length)
  );
}

function projectTable(pyproject: string): string | null {
  const start = pyproject.search(/^\[project\]$/m);
  if (start === -1) return null;
  const rest = pyproject.slice(start + "[project]".length);
  const next = rest.search(/^\[/m);
  return pyproject.slice(start, next === -1 ? undefined : start + "[project]".length + next);
}

/** Python's spelling of an npm version: 1.2.3-next.4 is 1.2.3rc4 (PEP 440). */
export function pythonVersion(npmVersion: string): string {
  const match = /^(\d+\.\d+\.\d+)(?:-[a-z]+\.(\d+))?$/.exec(npmVersion);
  if (!match) throw new Error(`can't express ${npmVersion} as a Python version`);
  return match[2] === undefined ? match[1] : `${match[1]}rc${match[2]}`;
}

if (import.meta.main) {
  const { version } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { version: string };
  const pyproject = readFileSync(pyprojectPath, "utf8");
  const lock = readFileSync(lockPath, "utf8");
  const expected = pythonVersion(version);
  const current = pyprojectVersion(pyproject);
  const locked = lockVersion(lock);
  if (process.argv.includes("--check")) {
    if (current !== expected || locked !== expected) {
      console.error(
        `sync-python-version: python/pyproject.toml has ${current ?? "no version"} and python/uv.lock ${locked ?? "none"}, but package.json is ${version} (expected ${expected}). Run: node scripts/sync-python-version.ts`,
      );
      process.exit(1);
    }
    console.log(`sync-python-version: python/pyproject.toml and uv.lock match package.json (${expected})`);
  } else {
    if (current !== expected) writeFileSync(pyprojectPath, withPyprojectVersion(pyproject, expected));
    if (locked !== expected) writeFileSync(lockPath, withLockVersion(lock, expected));
    console.log(`sync-python-version: python/pyproject.toml and uv.lock at ${expected}`);
  }
}
