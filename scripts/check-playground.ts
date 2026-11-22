/**
 * Keeps the playground inside constitution Principle II's exemption (FR-035): mock data only, with no server
 * actions, API routes or connections to real data. If this check has to be relaxed, the exemption has ended.
 *
 * Usage: node scripts/check-playground.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

export type PlaygroundFinding = { file?: string; line?: number; rule: string; match: string };

const DATABASE_CLIENTS = ["pg", "postgres", "mysql2", "drizzle-orm"];
const IMPORT = /(?:from\s+|import\s+|import\(\s*|require\(\s*)["']([^"']+)["']/g;
const USE_SERVER = /^\s*["']use server["'];?\s*$/;
const ABSOLUTE_URL = /["'`](https?:\/\/[^"'`]+)["'`]/g;
const LOCAL_URL = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?:[:/]|$)/;
const NETWORK_CALL = /\b(?:fetch|axios(?:\.\w+)?|\.open)\s*\(/;
/** A same-origin API address, such as "/api/core-platform/v1/notes": the playground has no API to call. */
const RELATIVE_API = /["'`]\/api\//;

export function scanSource(source: string): PlaygroundFinding[] {
  const findings: PlaygroundFinding[] = [];
  source.split("\n").forEach((line, index) => {
    const at = { line: index + 1 };
    if (USE_SERVER.test(line)) findings.push({ ...at, rule: "server-action", match: line.trim() });
    for (const [, spec] of line.matchAll(IMPORT)) {
      if (/^@avrik-ai\/core-platform\/(?:server|db)(?:\/|$)/.test(spec)) {
        findings.push({ ...at, rule: "server-entry-point", match: spec });
      }
      if (DATABASE_CLIENTS.some((client) => spec === client || spec.startsWith(`${client}/`))) {
        findings.push({ ...at, rule: "database-client", match: spec });
      }
    }
    if (NETWORK_CALL.test(line)) {
      if (RELATIVE_API.test(line)) findings.push({ ...at, rule: "api-request", match: line.trim() });
      for (const [, url] of line.matchAll(ABSOLUTE_URL)) {
        if (!LOCAL_URL.test(url)) findings.push({ ...at, rule: "remote-request", match: url });
      }
    }
  });
  return findings;
}

function walk(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const SOURCE = /\.(?:tsx?|jsx?|mjs)$/;

/** Resolves an import to a source file, or null for a package or a file that isn't there. */
function resolveImport(root: string, from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else if (spec === "examples" || spec.startsWith("examples/")) base = resolve(root, spec);
  else return null;
  const candidates = [base, ...[".ts", ".tsx", ".js", ".jsx", ".mjs"].map((ext) => `${base}${ext}`)];
  candidates.push(...["index.ts", "index.tsx", "index.js"].map((name) => join(base, name)));
  // TypeScript sources import siblings as "./x.js" or "./x.ts"; try the name without the extension too.
  if (/\.(?:js|ts)$/.test(base)) candidates.push(`${base.replace(/\.(?:js|ts)$/, "")}.tsx`);
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null;
}

const importsOf = (source: string) => [...source.matchAll(IMPORT)].map((match) => match[1] as string);

/**
 * The files under `examples/` that the playground imports, directly or through other example files (feature 007,
 * T079). The playground shows the example modules' views with mock props, so those files must stay mock-safe too.
 */
export function exampleFilesImported(root: string, appFiles: string[]): string[] {
  const examples = resolve(root, "examples") + sep;
  const seen = new Set<string>();
  const queue: string[] = [];
  const visit = (from: string, source: string) => {
    for (const spec of importsOf(source)) {
      const target = resolveImport(root, from, spec);
      if (target?.startsWith(examples) && !seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
  };
  for (const file of appFiles) visit(file, readFileSync(file, "utf8"));
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (SOURCE.test(file)) visit(file, readFileSync(file, "utf8"));
  }
  return [...seen].filter((file) => SOURCE.test(file)).sort();
}

export function scanPlayground(root: string): PlaygroundFinding[] {
  const findings: PlaygroundFinding[] = [];
  if (existsSync(join(root, "pages", "api")) || existsSync(join(root, "src", "pages", "api"))) {
    findings.push({ file: "pages/api", rule: "api-route", match: "pages/api" });
  }
  const app = join(root, "app");
  if (!existsSync(app)) return findings;
  const appFiles: string[] = [];
  for (const file of walk(app)) {
    const path = relative(root, file);
    if (/^route\.(?:ts|tsx|js|jsx|mjs)$/.test(basename(file))) {
      findings.push({ file: path, rule: "api-route", match: basename(file) });
    }
    if (!SOURCE.test(file)) continue;
    appFiles.push(file);
    for (const finding of scanSource(readFileSync(file, "utf8"))) findings.push({ ...finding, file: path });
  }
  for (const file of exampleFilesImported(root, appFiles)) {
    for (const finding of scanSource(readFileSync(file, "utf8"))) {
      findings.push({ ...finding, file: relative(root, file) });
    }
  }
  return findings;
}

function main() {
  const findings = scanPlayground(process.cwd());
  for (const finding of findings) {
    console.error(`${finding.file}${finding.line ? `:${finding.line}` : ""}  ${finding.rule}  ${finding.match}`);
  }
  if (findings.length > 0) {
    console.error(
      `\ncheck-playground: ${findings.length} problem(s). The playground would lose its exemption from constitution Principle II.`,
    );
    process.exit(1);
  }
  console.log("check-playground: mock data only, no server actions or API routes");
}

if (import.meta.main) main();
