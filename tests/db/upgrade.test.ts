/**
 * US3: upgrading keeps every record and product reference, and an application on the older version keeps working
 * (FR-037, SC-003, US3 scenario 2).
 *
 * Baselines: every released tag (v*), the merge base with main, and every earlier prefix of the current migrations.
 * History comes from CORE_PLATFORM_GIT_DIR when it's set, because `pnpm ci:local` tests a copy with no history.
 */
import { getTableName, is } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { HANDOVER_TABLES } from "../../scripts/check-migrations.ts";
import { migrateCorePlatform } from "../../src/db/migrate.ts";
import { loadRepresentativeData, type RowSnapshot, snapshotRows } from "./fixtures/representative-data.ts";
import { createDatabase, dropDatabase, type TestDatabase } from "./helpers.ts";
import { migrateSampleProducts } from "./products.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const MIGRATIONS = "src/db/migrations";

type Journal = { version: string; dialect: string; entries: { tag: string; when: number }[] };
type Baseline = { name: string; journal: Journal; files: Map<string, string>; schemaRef?: string };

function git(args: string[]) {
  const gitDir = process.env.CORE_PLATFORM_GIT_DIR;
  const result = spawnSync("git", gitDir ? ["--git-dir", gitDir, ...args] : args, { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout : undefined;
}

function baselineAt(ref: string, name: string): Baseline | undefined {
  const journalFile = git(["show", `${ref}:${MIGRATIONS}/meta/_journal.json`]);
  if (!journalFile) return undefined;
  const journal = JSON.parse(journalFile) as Journal;
  const files = new Map(
    journal.entries.map((entry) => [entry.tag, git(["show", `${ref}:${MIGRATIONS}/${entry.tag}.sql`]) ?? ""]),
  );
  return { name, journal, files, schemaRef: ref };
}

function baselines(): Baseline[] {
  const current = JSON.parse(readFileSync(join(root, MIGRATIONS, "meta/_journal.json"), "utf8")) as Journal;
  const currentFiles = new Map(
    current.entries.map((entry) => [entry.tag, readFileSync(join(root, MIGRATIONS, `${entry.tag}.sql`), "utf8")]),
  );
  const found: Baseline[] = [];
  for (const tag of (git(["tag", "--list", "v*"]) ?? "").split("\n").filter(Boolean)) {
    const baseline = baselineAt(tag, `release ${tag}`);
    if (baseline) found.push(baseline);
  }
  const mergeBase = git(["merge-base", "HEAD", "main"])?.trim();
  if (mergeBase)
    found.push(
      baselineAt(mergeBase, "main") ?? {
        name: "main (no migrations)",
        journal: { ...current, entries: [] },
        files: new Map(),
      },
    );
  for (let length = 1; length < current.entries.length; length++) {
    const entries = current.entries.slice(0, length);
    found.push({
      name: `this branch up to ${entries.at(-1)?.tag}`,
      journal: { ...current, entries },
      files: new Map(entries.map((entry) => [entry.tag, currentFiles.get(entry.tag) ?? ""])),
    });
  }
  return found;
}

function writeFolder(baseline: Baseline): string {
  const base = join(root, "tests/.tmp");
  mkdirSync(base, { recursive: true });
  const folder = mkdtempSync(join(base, "upgrade-"));
  mkdirSync(join(folder, "meta"));
  writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify(baseline.journal));
  for (const [tag, sql] of baseline.files) writeFileSync(join(folder, `${tag}.sql`), sql);
  return folder;
}

async function tableExists(database: TestDatabase, name: string) {
  const [row] = await database.query<{ exists: boolean }>("select to_regclass($1) is not null as exists", [name]);
  return row?.exists ?? false;
}

/** Every row from before is still there, with every column it had unchanged. New columns may appear. */
function expectRowsKept(before: RowSnapshot, after: RowSnapshot) {
  for (const [table, rows] of Object.entries(before)) {
    // Most tables have an id. sign_in_failures is keyed by account_key, authz_versions by key, and
    // role_permission_sets by its role and permission set.
    const key = (row: Record<string, unknown>) =>
      row.id ?? row.account_key ?? row.key ?? (row.role_id ? `${row.role_id}/${row.permission_set_id}` : undefined);
    // Migration 0021 moved the tables of its time to core_platform_handover, rows and all. 0032's have the same names.
    const moved = table.replace(/^core_platform\./, "core_platform_handover.");
    const handedOver = HANDOVER_TABLES.includes(table.replace(/^core_platform\./, "")) && after[moved];
    const afterRows = handedOver || after[table];
    const afterById = new Map((afterRows ?? []).map((row) => [key(row), row]));
    for (const row of rows) {
      const now = afterById.get(key(row));
      expect(now, `${table} ${String(key(row))} after the upgrade`).toBeDefined();
      for (const [column, value] of Object.entries(row)) {
        if (column === "updated_at") continue;
        expect(now?.[column], `${table}.${column} of ${String(key(row))}`).toEqual(value);
      }
    }
  }
}

describe("upgrading the platform", () => {
  const cases = baselines();

  it("has at least one baseline to upgrade from", () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  it.each(cases.map((baseline) => [baseline.name, baseline] as const))(
    "from %s keeps every record and product reference (SC-003)",
    async (_name, baseline) => {
      const database = await createDatabase();
      const folder = writeFolder(baseline);
      try {
        if (baseline.journal.entries.length > 0) {
          await migrateCorePlatform(database.db, { migrationsFolder: folder });
        }
        if (await tableExists(database, "core_platform.apps")) await migrateSampleProducts(database);
        await loadRepresentativeData(database);
        const before = await snapshotRows(database);

        await migrateCorePlatform(database.db);

        expectRowsKept(before, await snapshotRows(database));

        // An application on the older version still reads every table it knew, and still writes them.
        if (baseline.schemaRef && (await tableExists(database, "core_platform.users"))) {
          await expectOldDefinitionsWork(baseline.schemaRef, database);
        }
        const written = await loadRepresentativeData(database);
        // The tables migration 0021 handed over count only where 0032 has added its own.
        const stillHere = Object.keys(before).filter(
          (table) => !HANDOVER_TABLES.includes(table.replace(/^core_platform\./, "")),
        );
        expect(written).toBeGreaterThanOrEqual(stillHere.length);
      } finally {
        rmSync(folder, { recursive: true, force: true });
        await dropDatabase(database);
      }
    },
  );
});

/** Loads the table definitions from that version, and selects from every table through them. */
async function expectOldDefinitionsWork(ref: string, database: TestDatabase) {
  const files = (git(["ls-tree", "-r", "--name-only", ref, "src/db"]) ?? "")
    .split("\n")
    .filter((file) => file.endsWith(".ts"));
  if (!files.some((file) => file === "src/db/schema/index.ts")) return;
  const base = join(root, "tests/.tmp");
  const copy = mkdtempSync(join(base, "old-schema-"));
  try {
    for (const file of files) {
      const target = join(copy, file);
      mkdirSync(resolve(target, ".."), { recursive: true });
      writeFileSync(target, git(["show", `${ref}:${file}`]) ?? "");
    }
    const schema = (await import(join(copy, "src/db/schema/index.ts"))) as Record<string, unknown>;
    const db = drizzle(database.pool);
    for (const [name, table] of Object.entries(schema)) {
      // Only tables: the schema module also exports the corePlatform schema object.
      if (!is(table, PgTable)) continue;
      // Feature 012 moved these out of core_platform before the first release (Principle V, 2.0.1).
      if (HANDOVER_TABLES.includes(getTableName(table))) continue;
      await expect(db.select().from(table).limit(1), `select from ${name}`).resolves.toBeDefined();
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}
