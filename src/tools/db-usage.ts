/**
 * The database commands' usage text and exit codes (contracts/cli.md). Kept apart from db-cli.ts, which loads
 * src/db, so `core-platform brand check` starts without it.
 */

export const EXIT_CODES = {
  ok: 0,
  failed: 1,
  usage: 2,
  databaseNewer: 3,
  lockTimeout: 4,
  pending: 5,
  refused: 6,
  /** The same for a record in another org as for a missing one (feature 003). */
  notFound: 7,
} as const;

export const DB_USAGE = [
  "core-platform migrate [--database-url <url>] [--lock-timeout <seconds>] [--ddl-lock-timeout <seconds>]",
  "core-platform migrate status [--database-url <url>]",
  "core-platform seed [--database-url <url>]",
  "The connection string defaults to DATABASE_URL.",
].join("\n");
