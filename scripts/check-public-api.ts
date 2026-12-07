/**
 * Enforces that breaking changes ship only in major versions (FR-016, FR-029, constitution Principle V). API
 * Extractor reports the public API of each entry point; this script compares those reports and the token names with
 * the committed copies in api/, and fails on any removed or changed line unless the changeset is major. It can't see
 * behavior changes, which reviewers judge.
 *
 * One kind of changed line isn't a removal: the same line with string literals only added to a union or tuple, such as
 * `"a" | "b"` becoming `"a" | "b" | "c"` (feature 011's `module_event` audit kind). Those are listed as widened, for
 * reviewers to judge, since code that switches over every value may need a new case.
 *
 * Usage: node scripts/check-public-api.ts [--update]
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export type ApiSnapshot = { reports: Record<string, string>; tokens: string[] };
export type VersionBump = "major" | "minor" | "patch" | "none";

const root = resolve(import.meta.dirname, "..");
const API_DIR = join(root, "api");
const TOKENS_FILE = join(API_DIR, "tokens.json");
const ENTRY_POINTS = ["ui", "platform", "server", "extensions", "identity", "db", "api"];

/** Comments and blank lines don't change the API, and API Extractor's own notes move around. */
function apiLines(report: string): string[] {
  return report
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) => line && !line.startsWith("//") && !line.startsWith("/*") && !line.startsWith("*") && line !== "```",
    );
}

/** Runs of string literals joined by `|` or `,`: the members of a literal union or tuple. */
const LITERALS = /(["'])[^"']*\1(?:\s*[|,]\s*(["'])[^"']*\2)*/g;

function literalShape(line: string): { skeleton: string; groups: Set<string>[] } {
  const groups: Set<string>[] = [];
  const skeleton = line.replace(LITERALS, (run) => {
    groups.push(new Set(run.split(/\s*[|,]\s*/).map((member) => member.slice(1, -1))));
    return "\u0000";
  });
  return { skeleton, groups };
}

/** Whether `after` is `before` with string literals only added to its unions and tuples. */
export function widens(before: string, after: string): boolean {
  const a = literalShape(before);
  const b = literalShape(after);
  if (a.skeleton !== b.skeleton || a.groups.length !== b.groups.length || a.groups.length === 0) return false;
  let grew = false;
  for (const [index, group] of a.groups.entries()) {
    const wider = b.groups[index] as Set<string>;
    for (const member of group) if (!wider.has(member)) return false;
    if (wider.size > group.size) grew = true;
  }
  return grew;
}

export function comparePublicApi(baseline: ApiSnapshot, current: ApiSnapshot, bump: VersionBump, unreleased = false) {
  const removed: string[] = [];
  const additions: string[] = [];
  const widened: string[] = [];

  for (const entry of new Set([...Object.keys(baseline.reports), ...Object.keys(current.reports)])) {
    const before = apiLines(baseline.reports[entry] ?? "");
    const after = apiLines(current.reports[entry] ?? "");
    const afterSet = new Set(after);
    const beforeSet = new Set(before);
    const gone = before.filter((line) => !afterSet.has(line));
    const added = after.filter((line) => !beforeSet.has(line));
    for (const line of gone) {
      const index = added.findIndex((candidate) => widens(line, candidate));
      if (index === -1) {
        removed.push(`${entry}: ${line}`);
        continue;
      }
      widened.push(`${entry}: ${added[index]}`);
      added.splice(index, 1);
    }
    for (const line of added) additions.push(`${entry}: ${line}`);
  }

  const currentTokens = new Set(current.tokens);
  const baselineTokens = new Set(baseline.tokens);
  for (const token of baseline.tokens) if (!currentTokens.has(token)) removed.push(`token: ${token}`);
  for (const token of current.tokens) if (!baselineTokens.has(token)) additions.push(`token: ${token}`);

  return { problems: bump === "major" || unreleased ? [] : removed, removed, additions, widened };
}

/**
 * Whether the package has never been released (feature 012, research R12): its version is still 0.0.0 and no release
 * tag exists, neither `@avrik-ai/core-platform@*` (written by the version step) nor `go/v*` (the Go module's). Until then,
 * constitution Principle V (2.0.1) lets pending changesets remove or change any part of the contract.
 */
export function neverReleased(version: string, tags: readonly string[]): boolean {
  return (
    version === "0.0.0" && !tags.some((tag) => tag.startsWith("@avrik-ai/core-platform@") || tag.startsWith("go/v"))
  );
}

/** neverReleased for this checkout. History comes from CORE_PLATFORM_GIT_DIR when it's set, as in `pnpm ci:local`. */
export function isUnreleased(): boolean {
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
  const gitDir = process.env.CORE_PLATFORM_GIT_DIR;
  const args = ["tag", "--list", "@avrik-ai/core-platform@*", "go/v*"];
  const result = spawnSync("git", gitDir ? ["--git-dir", gitDir, ...args] : args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) return false;
  return neverReleased(version, result.stdout.split("\n").filter(Boolean));
}

function run(command: string, args: string[]) {
  return spawnSync(command, args, { cwd: root, encoding: "utf8" });
}

function bin(name: string) {
  return join(root, "node_modules/.bin", name);
}

/** Emits declarations to a temporary directory, then asks API Extractor for each entry point's report. */
function generateReports(): Record<string, string> {
  const work = mkdtempSync(join(tmpdir(), "core-platform-api-"));
  try {
    // API Extractor looks for a package.json above the entry point it analyzes.
    writeFileSync(join(work, "package.json"), JSON.stringify({ name: "@avrik-ai/core-platform", version: "0.0.0" }));
    const declarations = join(work, "types");
    const tsconfig = join(work, "tsconfig.json");
    writeFileSync(
      tsconfig,
      JSON.stringify({
        extends: join(root, "tsconfig.json"),
        compilerOptions: {
          noEmit: false,
          declaration: true,
          emitDeclarationOnly: true,
          allowImportingTsExtensions: true,
          rewriteRelativeImportExtensions: true,
          incremental: false,
          plugins: [],
          outDir: declarations,
          rootDir: join(root, "src"),
          paths: {},
          typeRoots: [join(root, "node_modules/@types")],
        },
        include: [
          join(root, "src/ui/index.ts"),
          join(root, "src/platform/index.ts"),
          join(root, "src/server/index.ts"),
          join(root, "src/extensions/index.ts"),
          join(root, "src/identity/index.ts"),
          join(root, "src/db/index.ts"),
          join(root, "src/api/index.ts"),
        ],
        exclude: [],
      }),
    );
    const compiled = run(bin("tsc"), ["-p", tsconfig]);
    if (compiled.status !== 0) throw new Error(`Could not emit declarations:\n${compiled.stdout}${compiled.stderr}`);

    const reports: Record<string, string> = {};
    for (const entry of ENTRY_POINTS) {
      const reportDir = join(work, "reports", entry);
      mkdirSync(reportDir, { recursive: true });
      const configPath = join(work, `api-extractor.${entry}.json`);
      const base = JSON.parse(readFileSync(join(root, "api-extractor.json"), "utf8"));
      writeFileSync(
        configPath,
        JSON.stringify({
          ...base,
          projectFolder: root,
          mainEntryPointFilePath: join(declarations, entry, "index.d.ts"),
          compiler: { tsconfigFilePath: tsconfig },
          apiReport: { enabled: true, reportFolder: reportDir, reportTempFolder: reportDir, reportFileName: entry },
        }),
      );
      const result = run(bin("api-extractor"), ["run", "--local", "--config", configPath]);
      const file = readdirSync(reportDir).find((name) => name.endsWith(".api.md"));
      if (!file) throw new Error(`API Extractor wrote no report for ./${entry}:\n${result.stdout}${result.stderr}`);
      reports[entry] = readFileSync(join(reportDir, file), "utf8");
    }
    return reports;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function readTokens(): string[] {
  const source = readFileSync(join(root, "src/tools/brand-check/tokens.ts"), "utf8");
  return [...source.matchAll(/^ {2}"(--[a-z0-9-]+)",$/gm)].map((match) => match[1] as string);
}

function readBaseline(): ApiSnapshot | undefined {
  if (!existsSync(TOKENS_FILE)) return undefined;
  const reports: Record<string, string> = {};
  for (const entry of ENTRY_POINTS) {
    const path = join(API_DIR, `${entry}.api.md`);
    if (existsSync(path)) reports[entry] = readFileSync(path, "utf8");
  }
  return { reports, tokens: JSON.parse(readFileSync(TOKENS_FILE, "utf8")) };
}

function writeBaseline({ reports, tokens }: ApiSnapshot) {
  mkdirSync(API_DIR, { recursive: true });
  for (const [entry, report] of Object.entries(reports)) writeFileSync(join(API_DIR, `${entry}.api.md`), report);
  writeFileSync(TOKENS_FILE, `${JSON.stringify(tokens, null, 2)}\n`);
}

/** Reads the highest bump in the pending changesets. */
export function pendingBump(): VersionBump {
  const directory = join(root, ".changeset");
  if (!existsSync(directory)) return "none";
  let bump: VersionBump = "none";
  const order: VersionBump[] = ["none", "patch", "minor", "major"];
  for (const name of readdirSync(directory)) {
    if (!name.endsWith(".md") || name === "README.md") continue;
    const match = readFileSync(join(directory, name), "utf8").match(
      /^["']@avrik-ai\/core-platform["']:\s*(major|minor|patch)/m,
    );
    const found = match?.[1] as VersionBump | undefined;
    if (found && order.indexOf(found) > order.indexOf(bump)) bump = found;
  }
  return bump;
}

function main() {
  const current: ApiSnapshot = { reports: generateReports(), tokens: readTokens() };

  if (process.argv.includes("--update")) {
    writeBaseline(current);
    console.log(`check-public-api: updated api/ (${current.tokens.length} tokens)`);
    return;
  }

  const baseline = readBaseline();
  if (!baseline) {
    console.error("check-public-api: api/ has no baseline. Run: pnpm api:update");
    process.exit(1);
  }

  const bump = pendingBump();
  const unreleased = isUnreleased();
  const { problems, additions, removed, widened } = comparePublicApi(baseline, current, bump, unreleased);
  if (unreleased && bump !== "major" && removed.length > 0) {
    console.log(
      "check-public-api: these lines were removed before the first release, which Principle V allows (removed, unreleased):\n",
    );
    for (const line of removed) console.log(`  - ${line}`);
  }
  if (widened.length > 0) {
    console.log("check-public-api: these lines only add values to a union, for reviewers to judge:\n");
    for (const line of widened) console.log(`  ~ ${line}`);
  }
  if (problems.length > 0) {
    console.error("Public API lines were removed or changed, which needs a major changeset and migration notes:\n");
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  if (additions.length > 0 || removed.length > 0 || widened.length > 0) {
    console.error(
      `check-public-api: the public API changed (${additions.length} added, ${widened.length} widened, ${removed.length} removed). Run: pnpm api:update`,
    );
    process.exit(1);
  }
  console.log("check-public-api: the public API matches api/");
}

if (import.meta.main) main();
