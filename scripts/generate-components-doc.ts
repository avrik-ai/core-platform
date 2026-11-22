/**
 * Writes COMPONENTS.md from the catalog and the playground examples (FR-012). It ships in the package, so products
 * can read the documentation without the playground (FR-004).
 *
 * Usage: node scripts/generate-components-doc.ts [--check]
 */

import { CATEGORY_LABELS, type CatalogEntry, catalog } from "../src/ui/catalog/index.ts";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const OUTPUT = join(root, "COMPONENTS.md");

/** Returns each example's source, plus any top-level helper it calls, keyed by `slug/Title`. */
export function readExampleSources(directory: string): Map<string, string> {
  const sources = new Map<string, string>();
  for (const category of readdirSync(directory, { withFileTypes: true })) {
    if (!category.isDirectory()) continue;
    const text = readFileSync(join(directory, category.name, "index.tsx"), "utf8");
    const keys = [...text.matchAll(/^ {2}"([a-z0-9-]+\/[^"]+)": /gm)];
    keys.forEach((match, index) => {
      const start = (match.index as number) + match[0].length;
      const end = keys[index + 1]?.index ?? text.lastIndexOf("};");
      let source = text.slice(start, end).trim().replace(/,$/, "");
      const helper = source.match(/\b(example[A-Z]\w*)\(/)?.[1];
      const helperSource = helper && text.match(new RegExp(`^function ${helper}\\([\\s\\S]*?^}$`, "m"))?.[0];
      if (helperSource) source = `${helperSource}\n\n${source}`;
      sources.set(match[1], source);
    });
  }
  return sources;
}

function renderEntry(entry: CatalogEntry, sources: Map<string, string>) {
  const lines = [
    `### ${entry.name}`,
    "",
    entry.summary,
    "",
    `Exports: ${entry.exports.map((name) => `\`${name}\``).join(", ")}`,
    "",
  ];
  if (entry.variants?.length) {
    lines.push(`Variants: ${entry.variants.map((variant) => `\`${variant}\``).join(", ")}`, "");
  }
  if (entry.options.length > 0) {
    lines.push("| Option | Type | Description |", "| --- | --- | --- |");
    for (const option of entry.options) {
      lines.push(`| \`${option.name}\` | \`${option.type.replaceAll("|", "\\|")}\` | ${option.description} |`);
    }
    lines.push("");
  }
  const first = entry.examples[0];
  const source = first && sources.get(`${entry.slug}/${first.title}`);
  if (source) lines.push("```tsx", source, "```", "");
  return lines.join("\n");
}

export function renderDocument(entries: CatalogEntry[], sources: Map<string, string>) {
  const parts = [
    "# Components",
    "",
    "Generated from the catalog by `scripts/generate-components-doc.ts`. Do not edit by hand.",
    "",
    "Everything here is imported from `@avrik-ai/core-platform/ui`. See the README for setup.",
    "",
  ];
  for (const [category, label] of Object.entries(CATEGORY_LABELS)) {
    const inCategory = entries.filter((entry) => entry.category === category);
    if (inCategory.length === 0) continue;
    parts.push(`## ${label}`, "", ...inCategory.map((entry) => renderEntry(entry, sources)));
  }
  return `${parts.join("\n").trimEnd()}\n`;
}

function main() {
  const document = renderDocument(catalog, readExampleSources(join(root, "app/_examples")));
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readFileSync(OUTPUT, "utf8");
    } catch {
      // Missing counts as stale.
    }
    if (current !== document) {
      console.error("COMPONENTS.md is out of date. Run: node scripts/generate-components-doc.ts");
      process.exit(1);
    }
    console.log("generate-components-doc: COMPONENTS.md is up to date");
    return;
  }
  writeFileSync(OUTPUT, document);
  console.log(`generate-components-doc: wrote ${catalog.length} entries`);
}

if (import.meta.main) main();
