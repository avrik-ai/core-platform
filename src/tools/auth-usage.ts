/**
 * The authentication commands' usage text (contracts/screens-cli-go.md, "CLI commands"). Kept apart from auth-cli.ts,
 * which loads the database and server modules, so other commands start without them.
 */

export const AUTH_USAGE = [
  "core-platform auth token create --org <slug> --user <email> --name <name> --expires <days>",
  "core-platform auth token list --user <email>",
  "core-platform auth token revoke --id <id>",
  "core-platform sso domain add --org <slug> <domain>",
  "core-platform sso domain verify --org <slug> <domain>",
  "core-platform sso domain require --org <slug> <domain> [--off]",
  "core-platform sso domain remove --org <slug> <domain>",
  "core-platform sso provider add-oidc --org <slug> --id <id> --issuer <url> --client-id <id> --client-secret <secret> --domain <domains>",
  "core-platform sso provider add-saml --org <slug> --id <id> --metadata <file or url> --domain <domains>",
  "core-platform sso provider list --org <slug>",
  "core-platform sso provider remove --org <slug> --id <id>",
  "core-platform scim token create --org <slug> --name <name>",
  "core-platform scim token list --org <slug>",
  "core-platform scim token revoke --org <slug> --id <id>",
  "Each takes --database-url <url>, which defaults to DATABASE_URL. --domain takes a comma-separated list.",
].join("\n");

/** Whether these arguments name an authentication command, so bin/cli.ts knows to load auth-cli.ts. */
export function isAuthCommand(args: string[]): boolean {
  return args[0] === "auth" || args[0] === "sso" || args[0] === "scim";
}
