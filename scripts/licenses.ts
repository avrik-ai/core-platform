/**
 * The license allow-list (feature 008, FR-037, research R19), shared by check-licenses.ts and image-notices.ts. The
 * list itself is scripts/license-allow-list.json, which the Python package's license check reads too (feature 010).
 * Expressions are evaluated as SPDX, so "(MIT OR Apache-2.0)" passes and "GPL-3.0" doesn't. Anything else needs an
 * entry in license-exceptions.json with its reason.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const satisfies = require("spdx-satisfies") as (expression: string, allowed: string[]) => boolean;

/** The allow-list, shared with the Python check (python/scripts/check_licenses.py) in license-allow-list.json. */
export const ALLOWED: string[] = (
  JSON.parse(readFileSync(resolve(import.meta.dirname, "license-allow-list.json"), "utf8")) as { allowed: string[] }
).allowed;

/** Non-SPDX spellings some packages use, mapped to their SPDX id. */
const SPELLINGS: Record<string, string> = {
  "MIT License": "MIT",
  "Apache 2.0": "Apache-2.0",
  "Apache License 2.0": "Apache-2.0",
  BSD: "BSD-3-Clause",
};

export type Exception = { name: string; license: string; reason: string };

export function exceptions(root: string): Exception[] {
  return JSON.parse(readFileSync(resolve(root, "scripts/license-exceptions.json"), "utf8")).exceptions;
}

/** Whether a package's license is allowed, by the list or by an exception for that package and license. */
export function licenseAllowed(name: string, license: string, allowed: Exception[]): boolean {
  if (allowed.some((entry) => entry.name === name && entry.license === license)) return true;
  const expression = SPELLINGS[license] ?? license;
  try {
    return satisfies(expression, ALLOWED);
  } catch {
    return false;
  }
}

export type PackageLicense = { name: string; version: string; license: string };

/** The notices section: one line per package, sorted, between markers in THIRD_PARTY_NOTICES.md. */
export const BEGIN = "<!-- generated: dependencies (pnpm check:licenses) -->";
export const END = "<!-- end generated -->";

export function noticesSection(packages: PackageLicense[]): string {
  const lines = [...packages]
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
    .map((entry) => `| \`${entry.name}\` | ${entry.version} | ${entry.license} |`);
  return [
    BEGIN,
    "",
    "## Dependencies",
    "",
    "The package's runtime dependencies, each under its own license. Their license texts are in each package's",
    "own files, installed with it. Container images list everything they ship in `THIRD_PARTY_NOTICES-image.md`.",
    "",
    "| Package | Version | License |",
    "| --- | --- | --- |",
    ...lines,
    "",
    END,
  ].join("\n");
}

/** Replaces (or appends) the generated section of a notices file. */
export function withSection(notices: string, section: string): string {
  const start = notices.indexOf(BEGIN);
  const end = notices.indexOf(END);
  if (start === -1 || end === -1) return `${notices.trimEnd()}\n\n${section}\n`;
  return `${notices.slice(0, start)}${section}${notices.slice(end + END.length)}`;
}
