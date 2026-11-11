/**
 * Fails the build on hard-coded colors, fonts, radius and spacing (FR-009, FR-028, constitution Principle VIII).
 * Theme definitions are the only place literal values belong.
 *
 * Usage: node scripts/check-tokens.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export type TokenFinding = { line: number; rule: string; match: string };

const COLOR_UTILITIES = "bg|text|border|ring|fill|stroke|from|to|via|shadow|outline|decoration|divide|accent|caret";
const PALETTE =
  "red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone";
const SPACING_UTILITIES = "p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-x|space-y";

type Rule = { name: string; pattern: RegExp; allow?: (match: string) => boolean };

const RULES: Rule[] = [
  {
    name: "hex-color",
    pattern: /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g,
  },
  {
    name: "palette-class",
    pattern: new RegExp(`(?<![\\w-])(?:${COLOR_UTILITIES})-(?:${PALETTE})-(?:50|[1-9]00|950)\\b`, "g"),
  },
  {
    name: "literal-white-black",
    pattern: new RegExp(`(?<![\\w-])(?:${COLOR_UTILITIES})-(?:white|black)\\b`, "g"),
  },
  {
    name: "arbitrary-font",
    pattern: /(?<![\w-])font-\[[^\]]*\]/g,
    allow: (match) => /^font-\[\d+\]$/.test(match) || match.includes("var(--"),
  },
  { name: "font-family", pattern: /\bfont-family\s*:|\bfontFamily\s*:/g },
  {
    name: "literal-radius",
    pattern: /(?<![\w-])rounded(?:-[a-z]+)?-\[[^\]]*\]/g,
    allow: (match) => match.includes("var(--radius") || match.includes("inherit"),
  },
  {
    name: "literal-spacing",
    pattern: new RegExp(`(?<![\\w])-?(?:${SPACING_UTILITIES})-\\[[^\\]]*\\]`, "g"),
    allow: (match) => match.includes("--spacing(") || match.includes("var(--"),
  },
  {
    name: "literal-color-function",
    pattern: /\b(?:oklch|oklab|lab|lch|rgba?|hsla?)\((?!from[ _]var\(--|var\(--)/g,
  },
];

/** Selectors that match attributes Recharts writes, such as `[stroke='#ccc']`, paint nothing. */
const ATTRIBUTE_SELECTOR = /\[[a-z-]+=['"]#[0-9a-fA-F]{3,8}['"]\]/g;

export function scanSource(source: string): TokenFinding[] {
  const findings: TokenFinding[] = [];
  source.split("\n").forEach((rawLine, index) => {
    const line = rawLine.replace(ATTRIBUTE_SELECTOR, "");
    for (const rule of RULES) {
      for (const match of line.matchAll(rule.pattern)) {
        if (rule.allow?.(match[0])) continue;
        findings.push({ line: index + 1, rule: rule.name, match: match[0] });
      }
    }
  });
  return findings;
}

export const ROOTS = ["src", "app", "examples"];
// Email clients don't support CSS variables, so authentication emails carry literal brand colors. Brand definitions
// (feature 007) are theme definitions: a brand's colors, a module's accent, and the contrast defaults the console checks
// org and module accents against.
const EXCLUDED = [
  /^src\/ui\/styles\//,
  /^src\/tools\//,
  /^src\/server\/auth\/emails\.ts$/,
  /^src\/server\/console\/brand\.ts$/,
  /^src\/server\/directory\/accent\.ts$/,
  /^app\/_brands\//,
  /^app\/globals\.css$/,
  /^examples\/(?:[^/]+\/)*brand(?:\.ts|\/)/,
  // Build output and dependencies of the example apps.
  /(?:^|\/)(?:\.next|node_modules)\//,
];

/** Whether the check scans a repository-relative path. */
export function isScanned(path: string): boolean {
  return (
    ROOTS.some((root) => path.startsWith(`${root}/`)) &&
    /\.(tsx?|css)$/.test(path) &&
    !EXCLUDED.some((pattern) => pattern.test(path))
  );
}

function walk(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    if (name === ".next" || name === "node_modules") return [];
    const path = join(directory, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

function main() {
  const root = process.cwd();
  let total = 0;
  for (const base of ROOTS) {
    if (!existsSync(join(root, base))) continue;
    for (const file of walk(join(root, base))) {
      const path = relative(root, file);
      if (!isScanned(path)) continue;
      for (const finding of scanSource(readFileSync(file, "utf8"))) {
        console.error(`${path}:${finding.line}  ${finding.rule}  ${finding.match}`);
        total++;
      }
    }
  }
  if (total > 0) {
    console.error(`\ncheck-tokens: ${total} hard-coded style(s) found. Use theme tokens instead.`);
    process.exit(1);
  }
  console.log("check-tokens: no hard-coded styles found");
}

if (import.meta.main) main();
