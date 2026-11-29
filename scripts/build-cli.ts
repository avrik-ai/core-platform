/**
 * Compiles bin/cli.ts to dist/cli.mjs for the published package. Node won't strip TypeScript types under
 * node_modules, and installed packages have no postcss or culori of their own, so both are bundled in. So are
 * drizzle-orm, pg and uuid, which `./db` only lists as optional peers, so `npx core-platform migrate` needs nothing
 * else installed (research R18). Migrations aren't bundled: the CLI reads them from <package root>/src/db/migrations.
 * check-licenses.ts puts the bundled packages, with their license texts, in THIRD_PARTY_NOTICES.md through
 * `bundledPackages`.
 */

import { type BuildOptions, build } from "esbuild";

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

const options: BuildOptions = {
  absWorkingDir: root,
  entryPoints: [resolve(root, "bin/cli.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  // `./server` modules import "server-only", which throws outside React Server Components unless this condition picks
  // its empty build. The CLI runs on the server, so the marker doesn't apply.
  conditions: ["react-server"],
  // cedar-wasm loads its .wasm file from beside its own code, so it stays an installed package (004 research R2).
  external: ["@cedar-policy/cedar-wasm"],
  banner: {
    js: [
      "#!/usr/bin/env node",
      'import { createRequire as __createRequire } from "node:module";',
      "const require = __createRequire(import.meta.url);",
    ].join("\n"),
  },
  define: {
    __DEFAULT_THEME_CSS__: JSON.stringify(readFileSync(resolve(root, "src/ui/styles/globals.css"), "utf8")),
  },
  logLevel: "warning",
};

export async function buildCli(outfile = resolve(root, "dist/cli.mjs")): Promise<string> {
  await build({ ...options, outfile });
  return outfile;
}

/** A package the command bundles, with the license and notice files it ships, which must travel with its code. */
export type BundledPackage = { name: string; version: string; license: string; texts: string[] };

/** A README's License section, for packages that ship no license file. */
function readmeLicense(dir: string): string | null {
  const readme = readdirSync(dir).find((file) => /^readme(\.(md|markdown|txt))?$/i.test(file));
  if (!readme) return null;
  const lines = readFileSync(join(dir, readme), "utf8").split("\n");
  const start = lines.findIndex((line) => /^#{1,6}\s*licen[cs]e\b/i.test(line));
  if (start === -1) return null;
  const level = (lines[start]?.match(/^#+/)?.[0] ?? "#").length;
  const end = lines.findIndex(
    (line, index) => index > start && /^#+\s/.test(line) && (line.match(/^#+/)?.[0] ?? "").length <= level,
  );
  const text = lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join("\n")
    .trim();
  return text === "" ? null : text;
}

/**
 * The texts that must travel with a package's code: its license files (LICENSE, LICENCE, COPYING) and its NOTICE file,
 * which Apache-2.0 asks to keep; else its README's License section; else scripts/license-texts/<package>.txt.
 */
export function licenseFiles(dir: string, name: string): string[] {
  const files = existsSync(dir) ? readdirSync(dir).sort() : [];
  const licenses = files.filter((file) => /^(licen[cs]e|copying)([.-].*)?$/i.test(file));
  const notices = files.filter((file) => /^notice(\.(md|txt))?$/i.test(file));
  const texts = [...licenses, ...notices].map((file) => readFileSync(join(dir, file), "utf8").trim());
  if (texts.length > 0) return texts;
  const readme = existsSync(dir) ? readmeLicense(dir) : null;
  if (readme) return [readme];
  const kept = resolve(root, "scripts/license-texts", `${name.replace("/", "__")}.txt`);
  return existsSync(kept) ? [readFileSync(kept, "utf8").trim()] : [];
}

/** The installed packages whose code the command bundles, from esbuild's metafile, without writing anything. */
export async function bundledPackages(): Promise<BundledPackage[]> {
  const result = await build({ ...options, outfile: "cli.mjs", write: false, metafile: true });
  const found = new Map<string, BundledPackage>();
  const inputs = Object.values(result.metafile?.outputs ?? {}).flatMap((output) => Object.entries(output.inputs));
  for (const [input, { bytesInOutput }] of inputs) {
    // Only code that reaches the output counts; esbuild drops what nothing uses, and some modules are empty.
    if (bytesInOutput === 0) continue;
    // Metafile paths are relative to the working directory, with forward slashes on every platform.
    const marker = input.lastIndexOf("node_modules/");
    if (marker === -1) continue;
    const rest = input.slice(marker + "node_modules/".length).split("/");
    const name = rest[0]?.startsWith("@") ? `${rest[0]}/${rest[1]}` : (rest[0] ?? "");
    const dir = join(root, input.slice(0, marker), "node_modules", name);
    const { version, license } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      version: string;
      license?: string;
    };
    if (found.has(`${name}@${version}`)) continue;
    found.set(`${name}@${version}`, { name, version, license: license ?? "UNKNOWN", texts: licenseFiles(dir, name) });
  }
  return [...found.values()];
}

if (import.meta.main) {
  // `--outfile <path>` writes elsewhere, so tests can build without racing over dist/cli.mjs.
  const flag = process.argv.indexOf("--outfile");
  const outfile = await buildCli(flag === -1 ? undefined : resolve(process.argv[flag + 1] ?? ""));
  console.log(`build-cli: wrote ${outfile}`);
}
