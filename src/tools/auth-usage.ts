/**
 * The authentication commands' usage text (contracts/screens-cli-go.md, "CLI commands"). Kept apart from auth-cli.ts,
 * which loads the database and server modules, so other commands start without them.
 */

export const AUTH_USAGE = [
  "core-platform auth token create --org <slug> --user <email> --name <name> --expires <days>",
  "core-platform auth token list --user <email>",
  "core-platform auth token revoke --id <id>",
  "core-platform signin requirements list --org <slug|id> [--json]",
  "core-platform signin requirements remove --org <slug|id> --domain <domain> [--yes]",
  "Each takes --database-url <url>, which defaults to DATABASE_URL.",
].join("\n");

/** Whether these arguments name an authentication command, so bin/cli.ts knows to load auth-cli.ts. */
export function isAuthCommand(args: string[]): boolean {
  return args[0] === "auth" || args[0] === "signin";
}
