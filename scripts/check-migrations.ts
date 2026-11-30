/**
 * Keeps platform migrations safe to upgrade through (FR-029, FR-030, research R13). It fails when:
 *
 * 1. The table definitions changed without a migration (drizzle-kit would generate one).
 * 2. A migration that's on main was changed or removed, or main's journal isn't a prefix of this one.
 * 3. A new migration removes, renames or tightens something, unless the pending changeset is major. A statement that
 *    only looks destructive, such as replacing a check constraint to allow a new value, can be marked with a
 *    `-- additive: <reason>` comment line directly above it.
 *    Feature 012's hand-over of the enterprise tables is marked `-- handover: <reason>` instead, and accepted only
 *    when it touches those eleven tables and their guards (specs/012-editions-extension-points/research.md, R11).
 * 4. The first migration lost its `CREATE SCHEMA IF NOT EXISTS` (research R6).
 * 5. A new migration builds an index on a table an earlier migration created. Migrations run in one transaction, so
 *    the build blocks writes to the table until the whole run commits, and on audit_log every request waits (code
 *    review 2026-11-11, P1 #13). Mark one that's known to be small or quiet with a `-- locks: <reason>` comment line
 *    directly above it, and say in docs/database.md how large installs build it first.
 *
 * History comes from CORE_PLATFORM_GIT_DIR when it's set, because `pnpm ci:local` checks a copy with no history.
 *
 * Usage: node scripts/check-migrations.ts
 */

import { pendingBump } from "./check-public-api.ts";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const MIGRATIONS = "src/db/migrations";
const BASE_REF = "main";

export type Migration = { tag: string; sql: string };
export type Journal = { entries: { tag: string; when: number }[] };
export type Finding = { tag: string; statement: string; reason: string };

const DESTRUCTIVE: { pattern: RegExp; reason: string }[] = [
  { pattern: /\bDROP\s+(TABLE|SCHEMA|VIEW|TYPE|COLUMN)\b/i, reason: "removes something" },
  { pattern: /\bDROP\s+CONSTRAINT\b/i, reason: "removes or replaces a constraint" },
  { pattern: /\bRENAME\b/i, reason: "renames something" },
  { pattern: /\bALTER\s+COLUMN\s+\S+\s+(SET\s+DATA\s+)?TYPE\b/i, reason: "changes a column's type" },
  { pattern: /\bSET\s+NOT\s+NULL\b/i, reason: "makes an existing column required" },
  { pattern: /\bADD\s+CONSTRAINT\b/i, reason: "adds a requirement to an existing table" },
  { pattern: /\bCREATE\s+UNIQUE\s+INDEX\b/i, reason: "adds a uniqueness requirement to an existing table" },
];

/** The tables feature 012 hands over to the enterprise edition (research R11). */
export const HANDOVER_TABLES = [
  "org_domains",
  "sso_providers",
  "scim_tokens",
  "team_scim_links",
  "scim_connection_bindings",
  "scim_subjects",
  "scim_users",
  "scim_groups",
  "scim_group_members",
  "scim_projection_grants",
  "scim_identity_tombstones",
];
const HANDOVER_OBJECTS = new Set([
  ...HANDOVER_TABLES,
  "check_sso_provider_domains",
  "reject_domain_in_use",
  "sso_providers_check_domains",
  "org_domains_reject_in_use",
]);

/** Why a `-- handover:` statement isn't allowed, or null when it touches only the handed-over tables and guards. */
export function handoverProblem(code: string): string | null {
  if (/\bDO\s+\$\$/i.test(code)) {
    const listed = [...(code.match(/ARRAY\[([^\]]*)\]/i)?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
    if (listed.length === 0) return "a handover block must list the tables it moves";
    const other = listed.find((name) => !HANDOVER_TABLES.includes(name as string));
    return other ? `hands over ${other}, which isn't one of the extension tables` : null;
  }
  const targets = [
    ...code.matchAll(
      /\b(?:DROP\s+(?:TABLE|TRIGGER|FUNCTION|SCHEMA)(?:\s+IF\s+EXISTS)?)\s+(?:"core_platform"\.)?"?([a-z_]+)"?/gi,
    ),
  ].map((match) => match[1] as string);
  const other = targets.find((name) => !HANDOVER_OBJECTS.has(name));
  return other ? `removes ${other}, which isn't one of the extension tables or their guards` : null;
}

function statements(sql: string): string[] {
  return sql
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter(Boolean);
}

function tablesCreated(migrations: Migration[]): Set<string> {
  const created = new Set<string>();
  for (const migration of migrations) {
    for (const match of migration.sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?("[^"]+"\."[^"]+")/gi)) {
      created.add(match[1] as string);
    }
  }
  return created;
}

function targetTable(statement: string): string | undefined {
  return statement.match(/(?:ALTER TABLE|\bON)\s+(?:ONLY\s+)?("[^"]+"\."[^"]+")/i)?.[1];
}

/** Statements in new migrations that would break readers or writers on the previous minor version. */
export function destructiveStatements(newMigrations: Migration[]): Finding[] {
  const created = tablesCreated(newMigrations);
  const findings: Finding[] = [];
  for (const migration of newMigrations) {
    for (const statement of statements(migration.sql)) {
      if (/^--\s*additive:\s*\S/m.test(statement)) continue;
      const code = statement.replace(/^--.*$/gm, "");
      if (/^--\s*handover:\s*\S/m.test(statement)) {
        const problem = handoverProblem(code);
        if (problem)
          findings.push({ tag: migration.tag, statement: code.trim().split("\n")[0] ?? "", reason: problem });
        continue;
      }
      const table = targetTable(code);
      // Constraints and indexes on a table created in the same change are part of creating it.
      if (table && created.has(table) && !/\bDROP\s+(TABLE|COLUMN)\b|\bRENAME\b/i.test(code)) continue;
      for (const { pattern, reason } of DESTRUCTIVE) {
        if (pattern.test(code)) {
          findings.push({ tag: migration.tag, statement: code.trim().split("\n")[0] ?? "", reason });
          break;
        }
      }
      if (/\bADD\s+COLUMN\b[^;]*\bNOT\s+NULL\b/i.test(code) && !/\bDEFAULT\b/i.test(code)) {
        findings.push({ tag: migration.tag, statement: code.trim(), reason: "adds a required column with no default" });
      }
    }
  }
  return findings;
}

/**
 * Index builds on tables created before these migrations, without a `-- locks:` reason (rule 5). `earlier` are the
 * migrations already shipped.
 */
export function blockingIndexBuilds(earlier: Migration[], newMigrations: Migration[]): Finding[] {
  const existing = tablesCreated(earlier);
  const findings: Finding[] = [];
  for (const migration of newMigrations) {
    for (const statement of statements(migration.sql)) {
      if (/^--\s*locks:\s*\S/m.test(statement)) continue;
      const code = statement.replace(/^--.*$/gm, "");
      if (!/\bCREATE\s+(UNIQUE\s+)?INDEX\b/i.test(code)) continue;
      const table = targetTable(code);
      if (table && existing.has(table)) {
        findings.push({
          tag: migration.tag,
          statement: code.trim().split("\n")[0] ?? "",
          reason: `builds an index on ${table}, blocking its writes until the run commits`,
        });
      }
    }
  }
  return findings;
}

/** Problems with migrations that already shipped on the base branch. */
export function changedShippedMigrations(
  base: { journal: Journal; files: Map<string, string> },
  current: {
    journal: Journal;
    files: Map<string, string>;
  },
): string[] {
  const problems: string[] = [];
  base.journal.entries.forEach((entry, index) => {
    const now = current.journal.entries[index];
    if (!now || now.tag !== entry.tag || now.when !== entry.when) {
      problems.push(`the journal no longer starts with ${entry.tag} from ${BASE_REF}`);
    }
  });
  for (const [tag, sql] of base.files) {
    const now = current.files.get(tag);
    if (now === undefined) problems.push(`${tag} is on ${BASE_REF} and was removed`);
    else if (now !== sql) problems.push(`${tag} is on ${BASE_REF} and was changed. Write a new migration instead`);
  }
  return problems;
}

export function firstMigrationProblem(journal: Journal, files: Map<string, string>): string | undefined {
  const first = journal.entries[0];
  if (!first) return undefined;
  const sql = files.get(first.tag) ?? "";
  return /^CREATE SCHEMA IF NOT EXISTS "core_platform";/.test(sql.trimStart())
    ? undefined
    : `${first.tag} must start with CREATE SCHEMA IF NOT EXISTS "core_platform"; (research R6)`;
}

function git(args: string[]) {
  const gitDir = process.env.CORE_PLATFORM_GIT_DIR;
  const result = spawnSync("git", gitDir ? ["--git-dir", gitDir, ...args] : args, { cwd: root, encoding: "utf8" });
  return { ok: result.status === 0, out: result.stdout };
}

function readCurrent(): { journal: Journal; files: Map<string, string> } {
  const folder = join(root, MIGRATIONS);
  const journal = JSON.parse(readFileSync(join(folder, "meta/_journal.json"), "utf8")) as Journal;
  const files = new Map(
    journal.entries.map((entry) => [entry.tag, readFileSync(join(folder, `${entry.tag}.sql`), "utf8")]),
  );
  return { journal, files };
}

/** Migrations on the base branch, or an error when there's no history to compare with. */
export function readBase(): { journal: Journal; files: Map<string, string> } | { error: string } {
  if (!git(["rev-parse", "--verify", "--quiet", `${BASE_REF}^{commit}`]).ok) {
    return {
      error:
        `There is no ${BASE_REF} branch to compare migrations with. In a copy without history, set ` +
        "CORE_PLATFORM_GIT_DIR to the repository's .git directory.",
    };
  }
  const journalFile = git(["show", `${BASE_REF}:${MIGRATIONS}/meta/_journal.json`]);
  if (!journalFile.ok) return { journal: { entries: [] }, files: new Map() };
  const journal = JSON.parse(journalFile.out) as Journal;
  const files = new Map<string, string>();
  for (const entry of journal.entries) {
    const file = git(["show", `${BASE_REF}:${MIGRATIONS}/${entry.tag}.sql`]);
    if (file.ok) files.set(entry.tag, file.out);
  }
  return { journal, files };
}

/**
 * Runs drizzle-kit against a copy of the migrations, and returns the files it would add. drizzle-kit needs paths
 * relative to its working directory, and can print an error and still exit 0, so its output is checked too.
 */
function ungeneratedMigrations(): string[] {
  const cache = join(root, "node_modules/.cache");
  mkdirSync(cache, { recursive: true });
  const work = mkdtempSync(join(cache, "check-migrations-"));
  try {
    const out = join(work, "migrations");
    cpSync(join(root, MIGRATIONS), out, { recursive: true });
    const before = new Set(readdirSync(out));
    const config = join(work, "drizzle.config.ts");
    writeFileSync(
      config,
      `export default ${JSON.stringify({
        dialect: "postgresql",
        schema: "./src/db/schema/index.ts",
        out: `./${relative(root, out)}`,
        schemaFilter: ["core_platform"],
      })};\n`,
    );
    const result = spawnSync(join(root, "node_modules/.bin/drizzle-kit"), ["generate", "--config", config], {
      cwd: root,
      encoding: "utf8",
    });
    const output = `${result.stdout}${result.stderr}`;
    const added = readdirSync(out).filter((name) => !before.has(name));
    if (result.status !== 0 || (added.length === 0 && !output.includes("No schema changes"))) {
      throw new Error(`drizzle-kit generate didn't run cleanly:\n${output}`);
    }
    return added;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function main() {
  const problems: string[] = [];
  const current = readCurrent();

  const added = ungeneratedMigrations();
  if (added.length > 0) {
    problems.push(`The table definitions changed without a migration. Run: pnpm db:generate (${added.join(", ")})`);
  }

  const base = readBase();
  if ("error" in base) {
    console.error(`check-migrations: ${base.error}`);
    process.exit(1);
  }
  problems.push(...changedShippedMigrations(base, current));

  const firstProblem = firstMigrationProblem(current.journal, current.files);
  if (firstProblem) problems.push(firstProblem);

  const shipped = new Set(base.journal.entries.map((entry) => entry.tag));
  const newMigrations = current.journal.entries
    .filter((entry) => !shipped.has(entry.tag))
    .map((entry) => ({ tag: entry.tag, sql: current.files.get(entry.tag) ?? "" }));
  const earlier = base.journal.entries.map((entry) => ({ tag: entry.tag, sql: current.files.get(entry.tag) ?? "" }));
  const blocking = blockingIndexBuilds(earlier, newMigrations);
  if (blocking.length > 0) {
    problems.push(
      "These index builds block writes to an existing table; mark each with `-- locks: <reason>` and document a way to build it first:",
      ...blocking.map((finding) => `  ${finding.tag}: ${finding.reason}: ${finding.statement}`),
    );
  }
  const destructive = destructiveStatements(newMigrations);
  if (destructive.length > 0 && pendingBump() !== "major") {
    problems.push(
      "These statements need a major changeset and migration notes (docs/database.md, section 6):",
      ...destructive.map((finding) => `  ${finding.tag}: ${finding.reason}: ${finding.statement}`),
    );
  }

  if (problems.length > 0) {
    console.error("check-migrations:");
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(
    `check-migrations: ${current.journal.entries.length} migrations, ${newMigrations.length} not yet on ${BASE_REF}, all safe`,
  );
}

if (import.meta.main) main();
