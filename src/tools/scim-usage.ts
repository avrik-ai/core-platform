/**
 * The SCIM commands' usage text. Kept apart from scim-cli.ts, which loads the database and server modules, so other
 * commands start without them.
 */

export const SCIM_USAGE = [
  "core-platform scim reconcile --org <slug> [--yes] [--json]",
  "core-platform scim release --org <slug> [--yes] [--json]",
  "Each shows what it would change, and changes it with --yes.",
  "Each takes --database-url <url>, which defaults to DATABASE_URL.",
].join("\n");

/** Whether these arguments name a SCIM command, so bin/cli.ts knows to load scim-cli.ts. */
export function isScimCommand(args: string[]): boolean {
  return args[0] === "scim";
}
