/**
 * Lists every third-party package a built image ships, from its node_modules, checks each license against the
 * allow-list, and writes THIRD_PARTY_NOTICES-image.md (feature 008, FR-037, research R19). The Dockerfile runs it in
 * the build stage on the standalone output, so a disallowed license fails the image build.
 *
 * The image's JavaScript also bundles code from packages that aren't in its node_modules, such as Better Auth and
 * Drizzle. `--listing` takes `pnpm licenses list --json` from the build, so those are listed and checked too; the
 * listing is a superset of what's bundled, which is the safe side for notices.
 *
 * Usage: node scripts/image-notices.ts <root with node_modules> <output file> [--listing <pnpm licenses json>]
 */

import { exceptions, licenseAllowed, type PackageLicense } from "./licenses.ts";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [rootArg, outArg] = process.argv
  .slice(2)
  .filter((arg, index, all) => !arg.startsWith("--") && all[index - 1] !== "--listing");
const listingAt = process.argv.indexOf("--listing");
const listingPath = listingAt >= 0 ? process.argv[listingAt + 1] : undefined;
if (!rootArg || !outArg) {
  console.error("Usage: node scripts/image-notices.ts <root with node_modules> <output file>");
  process.exit(2);
}
const repo = resolve(import.meta.dirname, "..");

function licenseOf(manifest: { license?: unknown; licenses?: unknown }): string {
  if (typeof manifest.license === "string") return manifest.license;
  if (manifest.license && typeof manifest.license === "object" && "type" in manifest.license) {
    return String((manifest.license as { type: unknown }).type);
  }
  if (Array.isArray(manifest.licenses)) {
    return manifest.licenses.map((entry: { type?: unknown }) => String(entry.type)).join(" OR ");
  }
  return "Unknown";
}

/** Every package directory under node_modules, including pnpm's .pnpm store and scoped packages. */
function packageDirs(modules: string): string[] {
  if (!existsSync(modules)) return [];
  const dirs: string[] = [];
  for (const entry of readdirSync(modules)) {
    const path = join(modules, entry);
    if (entry === ".pnpm") {
      for (const stored of readdirSync(path)) dirs.push(...packageDirs(join(path, stored, "node_modules")));
    } else if (entry.startsWith("@")) {
      for (const scoped of readdirSync(path)) dirs.push(join(path, scoped));
    } else if (!entry.startsWith(".")) {
      dirs.push(path);
    }
  }
  return dirs;
}

const found = new Map<string, PackageLicense>();
for (const dir of packageDirs(join(resolve(rootArg), "node_modules"))) {
  const manifestPath = join(dir, "package.json");
  if (!existsSync(manifestPath)) continue;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!manifest.name || !manifest.version || String(manifest.name).startsWith("@avrik-ai/")) continue;
  found.set(`${manifest.name}@${manifest.version}`, {
    name: manifest.name,
    version: manifest.version,
    license: licenseOf(manifest),
  });
}

const bundled = new Map<string, PackageLicense>();
if (listingPath) {
  const listing = JSON.parse(readFileSync(resolve(listingPath), "utf8")) as Record<
    string,
    { name: string; versions: string[] }[]
  >;
  for (const [license, packages] of Object.entries(listing)) {
    for (const entry of packages) {
      for (const version of entry.versions) {
        const key = `${entry.name}@${version}`;
        if (!found.has(key)) bundled.set(key, { name: entry.name, version, license });
      }
    }
  }
}

const allowed = exceptions(repo);
const refused = [...found.values(), ...bundled.values()].filter(
  (entry) => !licenseAllowed(entry.name, entry.license, allowed),
);
if (refused.length > 0) {
  console.error(
    `image-notices: licenses not allowed:\n${refused.map((entry) => `  ${entry.name}@${entry.version}: ${entry.license}`).join("\n")}`,
  );
  process.exit(1);
}
const rowsOf = (packages: Map<string, PackageLicense>) =>
  [...packages.values()]
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
    .map((entry) => `| \`${entry.name}\` | ${entry.version} | ${entry.license} |`);
const rows = rowsOf(found);
const bundledRows = rowsOf(bundled);
writeFileSync(
  resolve(outArg),
  [
    "# Third-Party Notices: container image",
    "",
    "Every third-party package this image ships, each under its own license, whose text is in the package's own",
    "files in the image. The image's Debian base packages keep their copyright files in `/usr/share/doc`.",
    "",
    "| Package | Version | License |",
    "| --- | --- | --- |",
    ...rows,
    "",
    ...(bundledRows.length
      ? [
          "## Built from",
          "",
          "Packages installed when the image was built. Parts of them are bundled into the image's JavaScript.",
          "",
          "| Package | Version | License |",
          "| --- | --- | --- |",
          ...bundledRows,
          "",
        ]
      : []),
  ].join("\n"),
);
console.log(`image-notices: ${rows.length} packages shipped, ${bundledRows.length} more built from`);
