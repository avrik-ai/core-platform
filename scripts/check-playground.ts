/**
 * Keeps the playground inside constitution Principle II's exemption (FR-035): mock data only, with no server
 * actions, API routes or connections to real data. If this check has to be relaxed, the exemption has ended.
 *
 * Usage: node scripts/check-playground.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";

export type PlaygroundFinding = { file?: string; line?: number; rule: string; match: string };

const DATABASE_CLIENTS = ["pg", "postgres", "mysql2", "drizzle-orm"];
const IMPORT = /(?:from\s+|import\s+|import\(\s*|require\(\s*)["']([^"']+)["']/g;
const USE_SERVER = /^\s*["']use server["'];?\s*$/;
const ABSOLUTE_URL = /["'`](https?:\/\/[^"'`]+)["'`]/g;
const LOCAL_URL = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?:[:/]|$)/;
const NETWORK_CALL = /\b(?:fetch|axios(?:\.\w+)?|\.open)\s*\(/;

export function scanSource(source: string): PlaygroundFinding[] {
  const findings: PlaygroundFinding[] = [];
  source.split("\n").forEach((line, index) => {
    const at = { line: index + 1 };
    if (USE_SERVER.test(line)) findings.push({ ...at, rule: "server-action", match: line.trim() });
    for (const [, spec] of line.matchAll(IMPORT)) {
      if (/^@avrik\/core-platform\/(?:server|db)(?:\/|$)/.test(spec)) {
        findings.push({ ...at, rule: "server-entry-point", match: spec });
      }
      if (DATABASE_CLIENTS.some((client) => spec === client || spec.startsWith(`${client}/`))) {
        findings.push({ ...at, rule: "database-client", match: spec });
      }
    }
    if (NETWORK_CALL.test(line)) {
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

export function scanPlayground(root: string): PlaygroundFinding[] {
  const findings: PlaygroundFinding[] = [];
  if (existsSync(join(root, "pages", "api")) || existsSync(join(root, "src", "pages", "api"))) {
    findings.push({ file: "pages/api", rule: "api-route", match: "pages/api" });
  }
  const app = join(root, "app");
  if (!existsSync(app)) return findings;
  for (const file of walk(app)) {
    const path = relative(root, file);
    if (/^route\.(?:ts|tsx|js|jsx|mjs)$/.test(basename(file))) {
      findings.push({ file: path, rule: "api-route", match: basename(file) });
    }
    if (!/\.(?:tsx?|jsx?|mjs)$/.test(file)) continue;
    for (const finding of scanSource(readFileSync(file, "utf8"))) findings.push({ ...finding, file: path });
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
