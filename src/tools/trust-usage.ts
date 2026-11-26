/**
 * The trust commands' usage text (docs/security.md). Kept apart from trust-cli.ts, which loads the database and server
 * modules, so other commands start without them.
 */

export const TRUST_USAGE = [
  "core-platform trust init [--version <n>] [--key-service <service> --key <key>] [--out <file>]",
  "core-platform trust wrap --key-service <service> --key <key> [--out <file>] [--database-url <url>]",
  "core-platform trust unwrap --out <file>",
  "core-platform trust status",
  "core-platform trust upgrade [--accept-changes]",
  "core-platform trust rotate",
  "core-platform trust public",
  "core-platform trust verify [<state key>]",
  "core-platform trust repair <state key> --by <name> --accept|--remove [--yes]",
  "core-platform trust accept-restore --by <name> [--yes]",
  "core-platform trust backend add <name> --by <name> [--key-service <service> --key <key>]",
  "core-platform trust backend secrets <name> [--key-service <service> --key <key>] [--backend-key -]",
  "core-platform trust backend list",
  "core-platform trust backend revoke <name> --by <name>",
  "Each but init and unwrap takes --database-url <url>, which defaults to DATABASE_URL; wrap uses it only when given.",
  "The installation key comes from CORE_PLATFORM_MASTER_KEY or CORE_PLATFORM_MASTER_KEY_FILE, plain or wrapped by a",
  "key service: aws-kms, gcp-kms, azure-key-vault or vault-transit (docs/security.md).",
].join("\n");

/** Whether these arguments name a trust command, so bin/cli.ts knows to load trust-cli.ts. */
export function isTrustCommand(args: string[]): boolean {
  return args[0] === "trust";
}
