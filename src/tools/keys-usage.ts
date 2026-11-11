/**
 * The service account and key commands' usage text (feature 008, research R13). Kept apart from keys-cli.ts, which
 * loads the database and server modules, so other commands start without them.
 */

export const KEYS_USAGE = [
  "core-platform keys sa list --org <slug> [--app <slug>]",
  "core-platform keys sa create --org <slug> --name <name> [--app <slug>] [--description <text>]",
  "core-platform keys create --org <slug> --service-account <name or id> --name <name> --days <30|90|180|365> [--app <slug>]",
  "core-platform keys rotate --org <slug> --id <key id> --overlap <none|1h|1d|7d>",
  "core-platform keys revoke --org <slug> --id <key id>",
  "Each takes --database-url <url>, which defaults to DATABASE_URL. A created key is printed once only.",
].join("\n");

/** Whether these arguments name a key command, so bin/cli.ts knows to load keys-cli.ts. */
export function isKeysCommand(args: string[]): boolean {
  return args[0] === "keys";
}
