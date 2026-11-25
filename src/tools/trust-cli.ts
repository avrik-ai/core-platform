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
import { trustedDatabase } from "../server/trust/database";
import {
  checkValue,
  formatKey,
  generateInstallationKey,
  KeyUnavailableError,
  rootPublicValue,
} from "../server/trust/keys";
import { createTrustRuntime, type TrustRuntime } from "../server/trust/runtime";
import { keyMismatch, readTrustState, TrustNotReadyError, upgradeTrust } from "../server/trust/upgrade";
import { EXIT_CODES } from "./db-usage";
import { existsSync, writeFileSync } from "node:fs";

export type TrustCommand =
  | { command: "init"; out?: string }
  | { command: "status" | "upgrade" | "public"; databaseUrl: string };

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
  const [, sub, ...rest] = args;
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
    return { command: sub, databaseUrl };
  }
  return { error: `Unknown command: ${args.join(" ")}` };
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
    if (command.command === "upgrade") {
      const result = await upgradeTrust(db, runtime, { log: context.log });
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
      context.log(`Passwords from before protection stop working after ${state.passwordDeadline.toISOString()}.`);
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
