/**
 * The audit commands' usage text (008 contracts/release.md, "CLI additions"). Kept apart from audit-cli.ts, which
 * loads the database and server modules, so other commands start without them.
 */

export const AUDIT_USAGE = [
  "core-platform audit list (--org <slug> | --installation) [--from <iso>] [--to <iso>] [--kind <kind>] [--actor-type <type>] [--actor-id <id>] [--action <action>] [--resource-type <type>] [--resource-id <id>] [--decision allow|deny] [--app <id>] [--source <source>] [--module <id>] [--limit <n>] [--json]",
  "core-platform audit export (--org <slug> | --installation) [the same filters] --out <file.csv>",
  "core-platform audit retention set (--org <slug> | --installation) --days <365|730|1095|2555|forever>",
  "core-platform audit retention run [--limit <n>]",
  "core-platform audit verify",
  "Each takes --database-url <url>, which defaults to DATABASE_URL. Times are UTC; the default range is the last 7 days.",
].join("\n");

export function isAuditCommand(args: string[]): boolean {
  return args[0] === "audit";
}
