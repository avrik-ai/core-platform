import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const MIGRATIONS = join(root, "src/db/migrations");

/** A migrations folder holding everything up to and including `tag`, as an earlier version had. Remove it after use. */
export function migrationsUntil(tag: string): string {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta/_journal.json"), "utf8")) as {
    entries: { tag: string }[];
  };
  const index = journal.entries.findIndex((entry) => entry.tag === tag);
  if (index === -1) throw new Error(`No migration ${tag}`);
  const base = join(root, "tests/.tmp");
  mkdirSync(base, { recursive: true });
  const folder = mkdtempSync(join(base, "until-"));
  mkdirSync(join(folder, "meta"));
  const entries = journal.entries.slice(0, index + 1);
  writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) cpSync(join(MIGRATIONS, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  return folder;
}
