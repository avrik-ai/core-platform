/**
 * Writes the inherited components' section of src/ui/index.ts as named re-exports. Next.js only drops unused
 * components from client bundles when the barrel names its exports: with `export *`, one client component imported
 * in a root layout pulls every component and Recharts into every page (research R5).
 *
 * Usage: node scripts/generate-ui-barrel.ts [--check]
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const COMPONENTS = join(root, "src/ui/components");
const BARREL = join(root, "src/ui/index.ts");
const START = "// --- generated:components:start ---";
const END = "// --- generated:components:end ---";

/** Runtime and type exports of one source file, in source order. Type-only exports keep their `type` keyword. */
export function namedExportsOf(source: string): string[] {
  const names: string[] = [];
  for (const [, list] of source.matchAll(/^export \{([^}]*)\}/gm)) {
    for (const raw of list.split(",")) {
      const item = raw.trim();
      if (!item) continue;
      const isType = item.startsWith("type ");
      const name = item
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/)
        .at(-1) as string;
      names.push(isType ? `type ${name}` : name);
    }
  }
  for (const [, name] of source.matchAll(/^export (?:async )?(?:function|const) ([A-Za-z0-9_]+)/gm)) names.push(name);
  for (const [, name] of source.matchAll(/^export (?:type|interface) ([A-Za-z0-9_]+)/gm)) names.push(`type ${name}`);
  return [...new Set(names)];
}

export function renderComponentExports(directory: string): string {
  return readdirSync(directory)
    .filter((file) => file.endsWith(".tsx"))
    .sort()
    .map((file) => {
      const names = namedExportsOf(readFileSync(join(directory, file), "utf8"));
      return `export { ${names.join(", ")} } from "./components/${file.replace(/\.tsx$/, "")}";`;
    })
    .join("\n");
}

function main() {
  const current = readFileSync(BARREL, "utf8");
  const startAt = current.indexOf(START);
  const endAt = current.indexOf(END);
  if (startAt < 0 || endAt < 0) throw new Error(`${BARREL} is missing its generated markers`);
  const next = `${current.slice(0, startAt)}${START}\n${renderComponentExports(COMPONENTS)}\n${current.slice(endAt)}`;

  if (process.argv.includes("--check")) {
    if (next !== current) {
      console.error("src/ui/index.ts is out of date. Run: node scripts/generate-ui-barrel.ts");
      process.exit(1);
    }
    console.log("generate-ui-barrel: src/ui/index.ts is up to date");
    return;
  }
  writeFileSync(BARREL, next);
  console.log("generate-ui-barrel: updated src/ui/index.ts");
}

if (import.meta.main) main();
