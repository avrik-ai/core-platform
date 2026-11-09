/**
 * Enforces catalog completeness (FR-008, FR-022, FR-027, SC-002), using the rules in data-model.md. The catalog
 * defines what "full component set" means, so nothing public can exist outside it.
 *
 * Usage: node scripts/check-catalog.ts
 */

import type { CatalogEntry } from "../src/ui/catalog/types.ts";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type CatalogProblem = { rule: string; message: string };

type CatalogInput = { entries: CatalogEntry[]; barrelExports: string[]; exampleKeys: string[] };

/** Hooks, providers and the theme and brand APIs are documented in the README, not as catalog entries. */
const EXEMPT = /^use[A-Z]|Provider$|^defineBrand$|^BrandLogo$/;
const WIDGET_STATES = ["loading", "empty", "error"] as const;

export function checkCatalog({ entries, barrelExports, exampleKeys }: CatalogInput): CatalogProblem[] {
  const problems: CatalogProblem[] = [];
  const report = (rule: string, message: string) => problems.push({ rule, message });
  const barrel = new Set(barrelExports);
  const documented = new Set(entries.flatMap((entry) => entry.exports));
  const keys = new Set(exampleKeys);
  const seen = new Set<string>();

  for (const name of barrelExports) {
    if (!documented.has(name) && !EXEMPT.test(name)) report("export-without-entry", `${name} has no catalog entry`);
  }

  const known = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.slug)) report("duplicate-slug", `Duplicate slug: ${entry.slug}`);
    seen.add(entry.slug);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.slug)) report("invalid-slug", `Not kebab-case: ${entry.slug}`);
    if (!entry.summary.trim()) report("empty-summary", `${entry.slug} has an empty summary`);
    if (entry.exports.length === 0) report("no-exports", `${entry.slug} lists no exports`);
    if (entry.examples.length === 0) report("no-examples", `${entry.slug} has no examples`);

    for (const name of entry.exports) {
      if (!barrel.has(name)) report("missing-export", `${entry.slug} lists ${name}, which ./ui doesn't export`);
    }
    for (const example of entry.examples) {
      const key = `${entry.slug}/${example.title}`;
      known.add(key);
      if (!keys.has(key)) report("missing-example", `${key} has no playground component`);
    }
    for (const variant of entry.variants ?? []) {
      if (!entry.examples.some((example) => example.variant === variant)) {
        report("variant-without-example", `${entry.slug} declares variant ${variant} with no example`);
      }
    }
    if (entry.kind === "widget") {
      for (const state of WIDGET_STATES) {
        if (!entry.examples.some((example) => example.states?.includes(state))) {
          report("widget-state-missing", `${entry.slug} has no ${state} example`);
        }
      }
    }
  }
  for (const key of exampleKeys) {
    if (!known.has(key)) report("unknown-example", `${key} isn't listed in the catalog`);
  }
  return problems;
}

/** Runtime exports of one source file: `export { A, B }`, `export function A` and `export const A`. */
export function exportsOfSource(source: string): string[] {
  const names = new Set<string>();
  for (const [, list] of source.matchAll(/^export \{([^}]*)\}/gm)) {
    for (const raw of list.split(",")) {
      const item = raw.trim();
      if (item && !item.startsWith("type ")) names.add(item.split(/\s+as\s+/).at(-1) as string);
    }
  }
  for (const [, name] of source.matchAll(/^export (?:async )?(?:function|const) ([A-Za-z0-9_]+)/gm)) names.add(name);
  return [...names];
}

/** Follows the barrel's `export *` and `export { ... } from` lines to list every runtime export. */
export function readBarrelExports(barrelPath: string): string[] {
  const names = new Set<string>();
  const source = readFileSync(barrelPath, "utf8");
  const resolveModule = (spec: string) => {
    const base = resolve(dirname(barrelPath), spec);
    return [`${base}.tsx`, `${base}.ts`, join(base, "index.ts")].find((path) => {
      try {
        return statSync(path).isFile();
      } catch {
        return false;
      }
    });
  };
  for (const [, spec] of source.matchAll(/^export \* from "([^"]+)"/gm)) {
    if (!spec.startsWith(".")) continue;
    const file = resolveModule(spec);
    if (file) {
      for (const name of exportsOfSource(readFileSync(file, "utf8"))) names.add(name);
    }
  }
  for (const [, list] of source.matchAll(/^export \{([^}]*)\} from/gm)) {
    for (const raw of list.split(",")) {
      const item = raw.trim();
      if (item && !item.startsWith("type ")) names.add(item.split(/\s+as\s+/).at(-1) as string);
    }
  }
  return [...names];
}

function walk(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** Example keys are the `"slug/Title":` properties of the maps in `app/_examples`. */
export function readExampleKeys(directory: string): string[] {
  return walk(directory)
    .filter((file) => file.endsWith(".tsx"))
    .flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/^\s*"([a-z0-9-]+\/[^"]+)":/gm)].map((match) => match[1]),
    );
}

async function main() {
  const { catalog } = await import("../src/ui/catalog/index.ts");
  const problems = checkCatalog({
    entries: catalog,
    barrelExports: readBarrelExports("src/ui/index.ts"),
    exampleKeys: readExampleKeys("app/_examples"),
  });
  for (const problem of problems) console.error(`${problem.rule}: ${problem.message}`);
  if (problems.length > 0) {
    console.error(`\ncheck-catalog: ${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log(`check-catalog: ${catalog.length} entries complete`);
}

if (import.meta.main) await main();
