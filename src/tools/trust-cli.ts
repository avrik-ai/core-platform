/**
 * The operator commands for the installation key and the protection it gives (docs/security.md).
 *
 * - `trust init` creates a key and shows its recovery copy and root public value once. It needs no database.
 * - `trust status` reports whether the installation is protected and with which key versions.
 * - `trust upgrade` brings an installation under protection.
 * - `trust public` prints the root public value backends pin.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import type { CorePlatformDatabase } from "../db/migrate";
import { legacyPasswordCount } from "../server/auth/password-format";
import { trustedDatabase } from "../server/trust/database";
import {
  checkValue,
  formatKey,
  generateInstallationKey,
  KeyUnavailableError,
  rootPublicValue,
} from "../server/trust/keys";
import { createTrustRuntime, type TrustRuntime } from "../server/trust/runtime";
import type { KeyCache } from "../server/trust/seal";
import { loadVerifiedState } from "../server/trust/state";
import { allStateKeys, keyMismatch, readTrustState, TrustNotReadyError, upgradeTrust } from "../server/trust/upgrade";
import { EXIT_CODES } from "./db-usage";
import { existsSync, writeFileSync } from "node:fs";

export type TrustCommand =
  | { command: "init"; out?: string }
  | { command: "status" | "public"; databaseUrl: string }
  | { command: "upgrade"; databaseUrl: string; acceptChanges: boolean }
  | { command: "verify"; databaseUrl: string; key?: string };

export type TrustCliContext = {
  log: (line: string) => void;
  error: (line: string) => void;
  /** For tests: the runtime to use instead of the environment's key. */
  runtime?: TrustRuntime;
  db?: CorePlatformDatabase;
};

export function parseTrustArgs(
  args: string[],
  env: Record<string, string | undefined>,
): TrustCommand | { error: string } {
  const [, sub, ...given] = args;
  // `trust upgrade --accept-changes` seals records that changed outside core-platform before protection, as they are.
  const acceptChanges = sub === "upgrade" && given.includes("--accept-changes");
  const rest = given.filter((arg) => !(sub === "upgrade" && arg === "--accept-changes"));
  if (sub === "verify") return parseVerify(rest, env);
  const options: Record<string, string> = {};
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index] ?? "";
    const value = rest[index + 1];
    if (!arg.startsWith("--")) return { error: `Unexpected argument: ${arg}` };
    if (value === undefined || value.startsWith("--")) return { error: `${arg} needs a value` };
    options[arg.slice(2)] = value;
    index++;
  }
  if (sub === "init") {
    const unknown = Object.keys(options).find((option) => option !== "out");
    if (unknown) return { error: `Unknown option: --${unknown}` };
    return { command: "init", ...(options.out ? { out: options.out } : {}) };
  }
  if (sub === "status" || sub === "upgrade" || sub === "public") {
    const unknown = Object.keys(options).find((option) => option !== "database-url");
    if (unknown) return { error: `Unknown option: --${unknown}` };
    const databaseUrl = options["database-url"] ?? env.DATABASE_URL;
    if (!databaseUrl) return { error: "Set DATABASE_URL or pass --database-url" };
    if (sub === "upgrade") return { command: sub, databaseUrl, acceptChanges };
    return { command: sub, databaseUrl };
  }
  return { error: `Unknown command: ${args.join(" ")}` };
}

/** `trust verify [<state key>] [--database-url <url>]` */
function parseVerify(rest: string[], env: Record<string, string | undefined>): TrustCommand | { error: string } {
  let databaseUrl = env.DATABASE_URL;
  let key: string | undefined;
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index] ?? "";
    if (arg === "--database-url") {
      const value = rest[index + 1];
      if (!value || value.startsWith("--")) return { error: "--database-url needs a value" };
      databaseUrl = value;
      index++;
    } else if (arg.startsWith("--")) return { error: `Unknown option: ${arg}` };
    else if (key) return { error: `Unexpected argument: ${arg}` };
    else key = arg;
  }
  if (!databaseUrl) return { error: "Set DATABASE_URL or pass --database-url" };
  if (key && !/^(builtins|install|org:[0-9a-f-]{36}|cred:[0-9a-f]{2})$/.test(key)) {
    return { error: `${key} isn't a state key: builtins, install, org:<org id> or cred:<2 hex digits>` };
  }
  return { command: "verify", databaseUrl, ...(key ? { key } : {}) };
}

/** Checks every record under every state key, or one, and reports what fails. Exit 1 when anything does. */
async function verify(db: CorePlatformDatabase, keys: KeyCache, key: string | undefined, context: TrustCliContext) {
  const stateKeys = key ? [key] : await allStateKeys(db);
  let problems = 0;
  for (const stateKey of stateKeys) {
    const state = await loadVerifiedState(db, keys, stateKey, { report: false });
    if (state.locked) {
      problems++;
      context.error(
        `${stateKey}: locked (${state.locked.check}${state.locked.table ? `, ${state.locked.table}` : ""})`,
      );
    }
    for (const failure of state.failures) {
      problems++;
      context.error(`${stateKey}: ${failure.table} ${failure.recordId} doesn't verify (${failure.check})`);
    }
  }
  if (problems === 0) {
    context.log(`Every record verifies (${stateKeys.length} state key${stateKeys.length === 1 ? "" : "s"}).`);
    return EXIT_CODES.ok;
  }
  context.error(
    `${problems} problem(s). A record changed with SQL doesn't verify; change records through core-platform's own commands.`,
  );
  return EXIT_CODES.failed;
}

function init(command: { out?: string }, context: TrustCliContext): number {
  const key = generateInstallationKey(1);
  const formatted = formatKey(key);
  if (command.out) {
    if (existsSync(command.out)) {
      context.error(`${command.out} already exists. Choose another file; an existing key is never replaced.`);
      return EXIT_CODES.refused;
    }
    writeFileSync(command.out, `${formatted}\n`, { mode: 0o600, flag: "wx" });
    context.log(`Wrote the installation key to ${command.out} (readable by its owner only).`);
    context.log(`Point CORE_PLATFORM_MASTER_KEY_FILE at it.`);
  } else {
    context.log(`CORE_PLATFORM_MASTER_KEY=${formatted}`);
  }
  context.log("");
  context.log("Recovery copy, shown once. Store it apart from the database and its backups:");
  context.log(`  ${formatted}`);
  context.log("Without it, a lost key means nobody can sign in and access data can't be read (docs/security.md).");
  context.log("");
  context.log(`Root public value, for backends (CORE_PLATFORM_ROOT_PUBLIC_KEY). Not a secret:`);
  context.log(`  ${rootPublicValue(key)}`);
  context.log(`Key check: ${checkValue(key)}`);
  return EXIT_CODES.ok;
}

export async function runTrustCommand(command: TrustCommand, context: TrustCliContext): Promise<number> {
  if (command.command === "init") return init(command, context);
  const runtime = context.runtime ?? createTrustRuntime();
  const pool = context.db ? undefined : new pg.Pool({ connectionString: command.databaseUrl, max: 2 });
  const db = trustedDatabase(context.db ?? (drizzle(pool as pg.Pool) as unknown as CorePlatformDatabase), runtime);
  try {
    const keys = await runtime.keys();
    if (command.command === "public") {
      for (const key of keys.keyring) context.log(rootPublicValue(key));
      return EXIT_CODES.ok;
    }
    if (command.command === "verify") return await verify(db, keys, command.key, context);
    if (command.command === "upgrade") {
      const result = await upgradeTrust(db, runtime, { log: context.log, acceptChanges: command.acceptChanges });
      if (result.alreadyProtected) context.log("The installation is already protected.");
      return EXIT_CODES.ok;
    }
    const state = await readTrustState(db);
    const mismatch = keyMismatch(keys, state);
    context.log(
      `Protected: ${state.protectedAt ? `yes, since ${state.protectedAt.toISOString()}` : "no (run `core-platform trust upgrade`)"}`,
    );
    context.log(`Key provider: ${runtime.provider.id}`);
    context.log(
      `Configured key versions: ${keys.keyring.map((key) => key.version).join(", ")} (current ${keys.current.version})`,
    );
    context.log(
      `Installation key versions: ${state.keyVersions.length ? state.keyVersions.map((entry) => `${entry.version}${entry.retiredAt ? " (retired)" : ""}`).join(", ") : "none yet"}`,
    );
    if (mismatch) {
      context.error(mismatch);
      return EXIT_CODES.refused;
    }
    if (state.passwordDeadline) {
      const legacy = await legacyPasswordCount(db);
      context.log(
        legacy
          ? `${legacy} password(s) are still in the form from before protection; they stop working after ${state.passwordDeadline.toISOString()} unless their owners sign in first.`
          : "Every password is stored in the keyed form.",
      );
    }
    return EXIT_CODES.ok;
  } catch (error) {
    if (error instanceof KeyUnavailableError || error instanceof TrustNotReadyError) {
      context.error(error.message);
      return EXIT_CODES.refused;
    }
    throw error;
  } finally {
    await pool?.end();
  }
}
