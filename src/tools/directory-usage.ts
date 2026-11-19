/**
 * The directory commands' usage text (005 contracts/screens-cli.md, "CLI"). Kept apart from directory-cli.ts, which
 * loads the database and server modules, so other commands start without them.
 */

export const DIRECTORY_USAGE = [
  "core-platform org create --name <name> --slug <slug> --owner <email> [--base-url <url>]",
  "core-platform org restore (--slug <slug> | --id <id>)",
  "core-platform org housekeeping",
  "core-platform org status            The installation's mode (single-org or multi-org) and how many orgs it has",
  "core-platform apps enable-module --module <id> (--org <slug> | --all-orgs) (--app <slug> | --all-apps)",
  "Each takes --database-url <url>, which defaults to DATABASE_URL.",
].join("\n");

export function isDirectoryCommand(args: string[]): boolean {
  return args[0] === "org" || args[0] === "apps";
}
