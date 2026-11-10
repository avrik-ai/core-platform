/**
 * The authorization commands' usage text (004 contracts/screens-cli-go.md, "CLI"). Kept apart from authz-cli.ts, which
 * loads the database and server modules, so other commands start without them.
 */

export const AUTHZ_USAGE = [
  "core-platform authz role assign --org <slug> (--user <email> | --team <name> | --service-account <name>) --role <name> [--app <slug>]",
  "core-platform authz role unassign --org <slug> (--user <email> | --team <name> | --service-account <name>) --role <name> [--app <slug>]",
  "core-platform authz role list --org <slug> [--user <email>] [--app <slug>]",
  "core-platform authz policies show --org <slug> --permission-set <name> [--version <n>]",
  "core-platform authz backend-key create --name <name>",
  "core-platform authz backend-key list",
  "core-platform authz backend-key revoke --id <id>",
  "Each takes --database-url <url>, which defaults to DATABASE_URL. Needs @cedar-policy/cedar-wasm installed.",
].join("\n");

export function isAuthzCommand(args: string[]): boolean {
  return args[0] === "authz";
}
