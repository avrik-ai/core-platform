/**
 * The licensing commands' usage text (feature 009, contracts/server.md, "CLI"). Kept apart from license-cli.ts, which
 * loads the database and server modules, so other commands start without them.
 */

export const LICENSE_USAGE = [
  "core-platform license show",
  "core-platform license install --file <path>",
  "core-platform license remove",
  "core-platform entitlements list [--org <id or slug>]",
  "core-platform entitlements grant --org <id or slug> --module <id> [--seats <n>] [--apps <n>] [--ends <ISO date>] [--grace-days <n>] [--read-only-days <n>]",
  "core-platform entitlements revoke --org <id or slug> --module <id>",
  "Each takes --database-url <url>, which defaults to DATABASE_URL.",
].join("\n");

export function isLicenseCommand(args: string[]): boolean {
  return args[0] === "license" || args[0] === "entitlements";
}
