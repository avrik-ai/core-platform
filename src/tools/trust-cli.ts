/**
 * The operator commands for the installation key and the protection it gives (docs/security.md).
 *
 * - `trust init` creates a key and shows its recovery copy and root public value once. With `--key-service`, it prints
 *   or writes the key only wrapped by that key service. It needs no database.
 * - `trust wrap` wraps the configured key, plain or already wrapped, for a key service. It needs no database.
 * - `trust status` reports whether the installation is protected and with which key versions.
 * - `trust upgrade` brings an installation under protection.
 * - `trust public` prints the root public value backends pin.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import type { CorePlatformDatabase } from "../db/migrate";
import { legacyPasswordCount } from "../server/auth/password-format";
import { seedFromAnchor } from "../server/trust/anchor";
import {
  addBackend,
  BackendIdentityError,
  backendSettings,
  listBackends,
  revokeBackend,
} from "../server/trust/backends";
import { trustedDatabase } from "../server/trust/database";
import { extensionTableStatus, extensionTablesProblem } from "../server/trust/extension-tables";
import type { KeyServiceResolver } from "../server/trust/key-services";
import { KEY_SERVICE_IDS } from "../server/trust/key-services";
import {
  checkValue,
  environmentKeys,
  formatKey,
  generateInstallationKey,
  type InstallationKey,
  KeyUnavailableError,
  rootPublicValue,
} from "../server/trust/keys";
import { acceptRestore, behindKeys, inspectState, repairState } from "../server/trust/repair";
import { accessRecordsByVersion, rotateTrust, sealsByVersion } from "../server/trust/rotate";
import { createTrustRuntime, type TrustRuntime } from "../server/trust/runtime";
import { databaseRoleProblem } from "../server/trust/schema-guard";
import type { KeyCache } from "../server/trust/seal";
import { loadVerifiedState } from "../server/trust/state";
import { allStateKeys, keyMismatch, readTrustState, TrustNotReadyError, upgradeTrust } from "../server/trust/upgrade";
import { bindings, wrapSecret } from "../server/trust/wrapped";
import { EXIT_CODES } from "./db-usage";
import { existsSync, writeFileSync } from "node:fs";

export type TrustCommand =
  | { command: "init"; out?: string; version?: number; keyService?: KeyServiceTarget }
  | { command: "wrap"; out?: string; keyService: KeyServiceTarget; databaseUrl?: string }
  | { command: "unwrap"; out: string }
  | { command: "status" | "public" | "rotate"; databaseUrl: string }
  | { command: "upgrade"; databaseUrl: string; acceptChanges: boolean }
  | { command: "verify"; databaseUrl: string; key?: string }
  | { command: "repair"; databaseUrl: string; key: string; by: string; mode: "accept" | "remove"; yes: boolean }
  | { command: "accept-restore"; databaseUrl: string; by: string; yes: boolean }
  | { command: "backend"; action: "add"; databaseUrl: string; name: string; by: string; keyService?: KeyServiceTarget }
  | { command: "backend"; action: "revoke"; databaseUrl: string; name: string; by: string }
  | {
      command: "backend";
      action: "secrets";
      databaseUrl: string;
      name: string;
      keyService?: KeyServiceTarget;
      /** The backend's signing key, plain or wrapped, or "-" to read it from standard input. */
      backendKey?: string;
    }
  | { command: "backend"; action: "list"; databaseUrl: string };

export type KeyServiceTarget = { provider: string; keyRef: string };

export type TrustCliContext = {
  log: (line: string) => void;
  error: (line: string) => void;
  /** For tests: the runtime to use instead of the environment's key. */
  runtime?: TrustRuntime;
  db?: CorePlatformDatabase;
  /** For tests: the key services to wrap with, instead of the configured ones. */
  keyServices?: KeyServiceResolver;
  /** For tests: what `--backend-key -` reads instead of standard input. */
  stdin?: () => Promise<string>;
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
  if (sub === "repair" || sub === "accept-restore") return parseRepair(sub, rest, env);
  if (sub === "backend") return parseBackend(rest, env);
  const options: Record<string, string> = {};
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index] ?? "";
    const value = rest[index + 1];
    if (!arg.startsWith("--")) return { error: `Unexpected argument: ${arg}` };
    if (value === undefined || value.startsWith("--")) return { error: `${arg} needs a value` };
    options[arg.slice(2)] = value;
    index++;
  }
  if (sub === "unwrap") {
    const unknown = Object.keys(options).find((option) => option !== "out");
    if (unknown) return { error: `Unknown option: --${unknown}` };
    if (!options.out) return { error: "trust unwrap needs --out <file>, a new file the plain key is written to" };
    return { command: "unwrap", out: options.out };
  }
  if (sub === "init" || sub === "wrap") {
    const allowed =
      sub === "init" ? ["out", "key-service", "key", "version"] : ["out", "key-service", "key", "database-url"];
    const unknown = Object.keys(options).find((option) => !allowed.includes(option));
    if (unknown) return { error: `Unknown option: --${unknown}` };
    const target = keyServiceTarget(options);
    if ("error" in target) return target;
    const out = options.out ? { out: options.out } : {};
    if (sub === "wrap") {
      if (!target.keyService) return { error: "trust wrap needs --key-service <service> and --key <key>" };
      const databaseUrl = options["database-url"];
      return { command: "wrap", keyService: target.keyService, ...out, ...(databaseUrl ? { databaseUrl } : {}) };
    }
    const version = options.version === undefined ? undefined : Number(options.version);
    if (version !== undefined && !(Number.isInteger(version) && version >= 1 && version <= 999_999)) {
      return { error: "--version must be a whole number from 1 to 999999" };
    }
    return {
      command: "init",
      ...out,
      ...(version !== undefined ? { version } : {}),
      ...(target.keyService ? { keyService: target.keyService } : {}),
    };
  }
  if (sub === "status" || sub === "upgrade" || sub === "public" || sub === "rotate") {
    const unknown = Object.keys(options).find((option) => option !== "database-url");
    if (unknown) return { error: `Unknown option: --${unknown}` };
    const databaseUrl = options["database-url"] ?? env.DATABASE_URL;
    if (!databaseUrl) return { error: "Set DATABASE_URL or pass --database-url" };
    if (sub === "upgrade") return { command: sub, databaseUrl, acceptChanges };
    return { command: sub, databaseUrl };
  }
  return { error: `Unknown command: ${args.join(" ")}` };
}

function keyServiceTarget(options: Record<string, string>): { keyService?: KeyServiceTarget } | { error: string } {
  const provider = options["key-service"];
  const keyRef = options.key;
  if (provider === undefined && keyRef === undefined) return {};
  if (!provider || !keyRef) return { error: "--key-service and --key go together" };
  if (!(KEY_SERVICE_IDS as readonly string[]).includes(provider)) {
    return { error: `--key-service must be one of ${KEY_SERVICE_IDS.join(", ")}` };
  }
  return { keyService: { provider, keyRef } };
}

/** The forms `authz_versions_key_valid` accepts; `<prefix>:<value>` is a keyed table's, such as `scim-group:<id>`. */
const STATE_KEY = /^(builtins|install|org:[0-9a-f-]{36}|cred:[0-9a-f]{2}|[a-z][a-z0-9-]{1,30}:[A-Za-z0-9_-]{1,64})$/;
const STATE_KEY_FORMS =
  "builtins, install, org:<org id>, cred:<2 hex digits> or <prefix>:<value>, such as scim-group:<id>";

/** `trust repair <state key> --by <name> --accept|--remove [--yes]`, `trust accept-restore --by <name> [--yes]` */
function parseRepair(
  sub: "repair" | "accept-restore",
  rest: string[],
  env: Record<string, string | undefined>,
): TrustCommand | { error: string } {
  let databaseUrl = env.DATABASE_URL;
  let by: string | undefined;
  let key: string | undefined;
  let mode: "accept" | "remove" | undefined;
  let yes = false;
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index] ?? "";
    if (arg === "--database-url" || arg === "--by") {
      const value = rest[index + 1];
      if (!value || value.startsWith("--")) return { error: `${arg} needs a value` };
      if (arg === "--by") by = value;
      else databaseUrl = value;
      index++;
    } else if (arg === "--yes") yes = true;
    else if (sub === "repair" && (arg === "--accept" || arg === "--remove")) {
      if (mode) return { error: "Choose one of --accept and --remove" };
      mode = arg === "--accept" ? "accept" : "remove";
    } else if (arg.startsWith("--")) return { error: `Unknown option: ${arg}` };
    else if (sub === "repair" && !key) key = arg;
    else return { error: `Unexpected argument: ${arg}` };
  }
  if (!databaseUrl) return { error: "Set DATABASE_URL or pass --database-url" };
  if (!by) return { error: `${sub} needs --by <your name>, recorded in the audit log` };
  if (sub === "accept-restore") return { command: "accept-restore", databaseUrl, by, yes };
  if (!key || !STATE_KEY.test(key)) {
    return { error: `repair needs a state key: ${STATE_KEY_FORMS}` };
  }
  if (!mode) return { error: "repair needs --accept (seal what fails as it is) or --remove (delete what fails)" };
  return { command: "repair", databaseUrl, key, by, mode, yes };
}

/** `trust backend add <name> --by <name>`, `trust backend list`, `trust backend revoke <name> --by <name>` */
function parseBackend(rest: string[], env: Record<string, string | undefined>): TrustCommand | { error: string } {
  const [action, ...more] = rest;
  if (action !== "add" && action !== "list" && action !== "revoke" && action !== "secrets") {
    return { error: "trust backend takes add <name>, list, secrets <name> or revoke <name>" };
  }
  const allowed: Record<string, string[]> = {
    add: ["--database-url", "--by", "--key-service", "--key"],
    revoke: ["--database-url", "--by"],
    list: ["--database-url"],
    secrets: ["--database-url", "--key-service", "--key", "--backend-key"],
  };
  let databaseUrl = env.DATABASE_URL;
  const options: Record<string, string> = {};
  let name: string | undefined;
  for (let index = 0; index < more.length; index++) {
    const arg = more[index] ?? "";
    if (arg.startsWith("--")) {
      if (!allowed[action]?.includes(arg)) return { error: `Unknown option: ${arg}` };
      const value = more[index + 1];
      // `--backend-key -` reads the key from standard input, so it never appears in the command line.
      if (!value || (value.startsWith("--") && value !== "-")) return { error: `${arg} needs a value` };
      if (arg === "--database-url") databaseUrl = value;
      else options[arg.slice(2)] = value;
      index++;
    } else if (action !== "list" && !name) name = arg;
    else return { error: `Unexpected argument: ${arg}` };
  }
  if (!databaseUrl) return { error: "Set DATABASE_URL or pass --database-url" };
  if (action === "list") return { command: "backend", action, databaseUrl };
  if (!name) return { error: `trust backend ${action} needs the backend's name` };
  const target = keyServiceTarget(options);
  if ("error" in target) return target;
  const wrapped = target.keyService ? { keyService: target.keyService } : {};
  if (action === "secrets") {
    const backendKey = options["backend-key"];
    return { command: "backend", action, databaseUrl, name, ...wrapped, ...(backendKey ? { backendKey } : {}) };
  }
  const by = options.by;
  if (!by) return { error: `trust backend ${action} needs --by <your name>, recorded in the audit log` };
  if (action === "revoke") return { command: "backend", action, databaseUrl, name, by };
  return { command: "backend", action, databaseUrl, name, by, ...wrapped };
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
  if (key && !STATE_KEY.test(key)) {
    return { error: `${key} isn't a state key: ${STATE_KEY_FORMS}` };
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

/** Wraps every version of a keyring for a key service, one value per version, as they go in the key setting. */
async function wrapKeyring(
  keyring: readonly InstallationKey[],
  target: KeyServiceTarget,
  context: TrustCliContext,
): Promise<string[]> {
  const values: string[] = [];
  for (const key of keyring) {
    values.push(
      await wrapSecret(
        {
          provider: target.provider,
          keyRef: target.keyRef,
          version: key.version,
          binding: bindings.installation(key.version),
          secret: key.key,
        },
        context.keyServices,
      ),
    );
  }
  return values;
}

/** Writes the key setting's value to a new file, readable by its owner only, or prints it. */
function deliver(lines: string[], out: string | undefined, what: string, context: TrustCliContext): boolean {
  if (out) {
    if (existsSync(out)) {
      context.error(`${out} already exists. Choose another file; an existing key is never replaced.`);
      return false;
    }
    writeFileSync(out, `${lines.join("\n")}\n`, { mode: 0o600, flag: "wx" });
    context.log(`Wrote ${what} to ${out} (readable by its owner only).`);
    context.log(`Point CORE_PLATFORM_MASTER_KEY_FILE at it.`);
  } else {
    context.log(`CORE_PLATFORM_MASTER_KEY=${lines.join(",")}`);
  }
  return true;
}

async function init(command: Extract<TrustCommand, { command: "init" }>, context: TrustCliContext): Promise<number> {
  const key = generateInstallationKey(command.version ?? 1);
  const formatted = formatKey(key);
  if (command.out && existsSync(command.out)) {
    context.error(`${command.out} already exists. Choose another file; an existing key is never replaced.`);
    return EXIT_CODES.refused;
  }
  if (command.keyService) {
    const wrapped = await wrapKeyring([key], command.keyService, context);
    deliver(wrapped, command.out, `the installation key, wrapped by ${command.keyService.provider}`, context);
  } else {
    deliver([formatted], command.out, "the installation key", context);
  }
  context.log("");
  context.log("Recovery copy, shown once. Store it apart from the database and its backups:");
  context.log(`  ${formatted}`);
  context.log(
    command.keyService
      ? "Without it, losing access to the key service means nobody can sign in and access data can't be read (docs/security.md)."
      : "Without it, a lost key means nobody can sign in and access data can't be read (docs/security.md).",
  );
  context.log("");
  context.log(`Root public value, for backends (CORE_PLATFORM_ROOT_PUBLIC_KEY). Not a secret:`);
  context.log(`  ${rootPublicValue(key)}`);
  context.log(`Key check: ${checkValue(key)}`);
  return EXIT_CODES.ok;
}

/** `trust wrap`: the configured keyring, plain or wrapped, wrapped again for a key service. */
async function wrap(
  command: Extract<TrustCommand, { command: "wrap" }>,
  runtime: TrustRuntime,
  context: TrustCliContext,
): Promise<number> {
  if (command.out && existsSync(command.out)) {
    context.error(`${command.out} already exists. Choose another file; an existing key is never replaced.`);
    return EXIT_CODES.refused;
  }
  const keys = await runtime.keys();
  const wrapped = await wrapKeyring(keys.keyring, command.keyService, context);
  // With the database, every backend's bundle keys too, worked out before anything is written, so a refusal leaves
  // nothing half done.
  const backendLines: string[] = [];
  const skipped: string[] = [];
  if (command.databaseUrl || context.db) {
    const pool = context.db ? undefined : new pg.Pool({ connectionString: command.databaseUrl, max: 2 });
    const db = trustedDatabase(context.db ?? (drizzle(pool as pg.Pool) as unknown as CorePlatformDatabase), runtime);
    try {
      // The configured key must be this installation's, or nothing would verify and the wrong key would be wrapped.
      const mismatch = keyMismatch(keys, await readTrustState(db));
      if (mismatch) {
        context.error(mismatch);
        return EXIT_CODES.refused;
      }
      for (const row of await listBackends(db)) {
        if (row.revokedAt) continue;
        if (!row.verifies) {
          skipped.push(row.name);
          continue;
        }
        const settings = await backendSettings(db, keys, {
          name: row.name,
          wrapWith: { ...command.keyService, ...(context.keyServices ? { resolve: context.keyServices } : {}) },
        });
        backendLines.push("", `${row.name}:`);
        for (const line of settings.environment)
          if (line.startsWith("CORE_PLATFORM_BUNDLE_KEY=")) backendLines.push(line);
        backendLines.push(
          `  and its signing key: core-platform trust backend secrets ${JSON.stringify(row.name)} --key-service ${command.keyService.provider} --key ${command.keyService.keyRef} --backend-key -`,
        );
      }
    } catch (error) {
      if (error instanceof BackendIdentityError) {
        context.error(`${error.message} Nothing was written.`);
        return EXIT_CODES.refused;
      }
      throw error;
    } finally {
      await pool?.end();
    }
  }
  if (!deliver(wrapped, command.out, `the installation key, wrapped by ${command.keyService.provider}`, context)) {
    return EXIT_CODES.refused;
  }
  context.log(
    `Wrapped key version${keys.keyring.length === 1 ? "" : "s"} ${keys.keyring.map((key) => key.version).join(", ")}. Nothing in the database changes.`,
  );
  context.log("Deploy it to every console instance and the CLI, then restart them; each unwraps it once at startup.");
  if (backendLines.length > 0) {
    context.log("");
    context.log(`Each backend's bundle keys, wrapped by ${command.keyService.provider}:`);
    for (const line of backendLines) context.log(line);
  }
  for (const name of skipped) {
    context.error(`Skipped ${name}: its record doesn't verify. Check it with \`core-platform trust verify\`.`);
  }
  return skipped.length > 0 ? EXIT_CODES.failed : EXIT_CODES.ok;
}

/** `trust unwrap`: the configured keyring, plain or wrapped, written plain to a new file, to leave a key service. */
async function unwrap(
  command: Extract<TrustCommand, { command: "unwrap" }>,
  runtime: TrustRuntime,
  context: TrustCliContext,
): Promise<number> {
  const keys = await runtime.keys();
  if (existsSync(command.out)) {
    context.error(`${command.out} already exists. Choose another file; an existing key is never replaced.`);
    return EXIT_CODES.refused;
  }
  writeFileSync(command.out, `${keys.keyring.map(formatKey).join("\n")}\n`, { mode: 0o600, flag: "wx" });
  context.log(`Wrote the installation key, plain, to ${command.out} (readable by its owner only).`);
  context.log("Point CORE_PLATFORM_MASTER_KEY_FILE at it and restart. Nothing in the database changes.");
  return EXIT_CODES.ok;
}

async function backend(
  db: CorePlatformDatabase,
  keys: KeyCache,
  command: Extract<TrustCommand, { command: "backend" }>,
  context: TrustCliContext,
): Promise<number> {
  try {
    if (command.action === "list") {
      const rows = await listBackends(db);
      if (rows.length === 0) context.log("No backends are registered. Add one with `core-platform trust backend add`.");
      for (const row of rows) {
        let state = row.verifies ? "active" : "doesn't verify";
        if (row.revokedAt) state = `revoked ${row.revokedAt.toISOString()}`;
        context.log(
          `${row.name}  ${row.id}  ${state}  last report ${row.lastBatchAt ? row.lastBatchAt.toISOString() : "never"}`,
        );
      }
      return EXIT_CODES.ok;
    }
    if (command.action === "revoke") {
      await revokeBackend(db, { name: command.name, by: command.by });
      context.log(`Revoked ${command.name}: what it reports from now on is refused. Recorded in the audit log.`);
      // Every backend reads with the same key, so revoking one doesn't stop it reading.
      context.log(
        "It can still read what the console publishes, with the bundle key it was given: that key is shared by every backend. If the backend's secrets may have leaked, rotate the installation key (`core-platform trust rotate`) and give the other backends their new secrets.",
      );
      return EXIT_CODES.ok;
    }
    const wrapWith = (target: KeyServiceTarget | undefined) =>
      target ? { wrapWith: { ...target, ...(context.keyServices ? { resolve: context.keyServices } : {}) } } : {};
    if (command.action === "secrets") {
      const given = command.backendKey === "-" ? await (context.stdin ?? readStdin)() : command.backendKey;
      const settings = await backendSettings(db, keys, {
        name: command.name,
        ...(given ? { backendKey: given } : {}),
        ...wrapWith(command.keyService),
        ...(context.keyServices ? { resolve: context.keyServices } : {}),
      });
      context.log(
        `Settings for ${command.name}${command.keyService ? `, wrapped by ${command.keyService.provider}` : ""}:`,
      );
      context.log("");
      for (const line of settings.environment) context.log(line);
      if (!given) {
        context.log("");
        context.log(
          "Its CORE_PLATFORM_BACKEND_KEY stays as it is. To wrap or rewrap it too, pass it with --backend-key -.",
        );
      }
      return EXIT_CODES.ok;
    }
    const added = await addBackend(db, keys, { name: command.name, by: command.by, ...wrapWith(command.keyService) });
    context.log(
      `Registered ${added.name}. Give it these settings${command.keyService ? `, wrapped by ${command.keyService.provider}` : ""}; the key is shown only now:`,
    );
    context.log("");
    for (const line of added.environment) context.log(line);
    context.log("");
    context.log("It reads the database with a role that can only read the published tables and write the inbox");
    context.log("(docs/database.md, section 4).");
    return EXIT_CODES.ok;
  } catch (error) {
    if (error instanceof BackendIdentityError || error instanceof KeyUnavailableError) {
      context.error(error.message);
      return EXIT_CODES.refused;
    }
    throw error;
  }
}

export async function runTrustCommand(command: TrustCommand, context: TrustCliContext): Promise<number> {
  try {
    if (command.command === "init") return await init(command, context);
    // Wrapping and unwrapping act on the installation's real key: never one made up for development.
    const configured = () =>
      context.runtime ?? createTrustRuntime({ keys: environmentKeys(process.env, { allowDevelopment: false }) });
    if (command.command === "wrap") return await wrap(command, configured(), context);
    if (command.command === "unwrap") return await unwrap(command, configured(), context);
  } catch (error) {
    if (error instanceof KeyUnavailableError) {
      context.error(error.message);
      return EXIT_CODES.refused;
    }
    throw error;
  }
  const runtime = context.runtime ?? createTrustRuntime();
  const pool = context.db ? undefined : new pg.Pool({ connectionString: command.databaseUrl, max: 2 });
  const db = trustedDatabase(context.db ?? (drizzle(pool as pg.Pool) as unknown as CorePlatformDatabase), runtime);
  try {
    const keys = await runtime.keys();
    // Heads kept outside the database, when CORE_PLATFORM_ANCHOR_FILE names them: what they hold counts as seen.
    const anchored = await seedFromAnchor(db, keys);
    if (anchored > 0) context.log(`Read ${anchored} counter(s) from the anchored heads.`);
    if (command.command === "public") {
      for (const key of keys.keyring) context.log(rootPublicValue(key));
      return EXIT_CODES.ok;
    }
    if (command.command === "verify") return await verify(db, keys, command.key, context);
    if (command.command === "backend") return await backend(db, keys, command, context);
    if (command.command === "repair") {
      const state = await inspectState(db, keys, command.key);
      if (!state.locked && state.failures.length === 0) {
        context.log(`${command.key}: every record verifies; nothing to repair.`);
        return EXIT_CODES.ok;
      }
      if (state.locked) context.log(`${command.key}: locked (${state.locked.check})`);
      for (const failure of state.failures) {
        context.log(
          `  ${command.mode === "remove" && failure.table !== "orgs" ? "remove" : "accept"} ${failure.table} ${failure.recordId} (${failure.check})`,
        );
      }
      if (!command.yes) {
        context.error("Nothing changed. Run it again with --yes to apply this.");
        return EXIT_CODES.refused;
      }
      const result = await repairState(db, keys, command.key, command.by, command.mode);
      context.log(
        `Repaired ${command.key}: ${result.resealed} sealed, ${result.removed} removed. Recorded in the audit log.`,
      );
      return EXIT_CODES.ok;
    }
    if (command.command === "accept-restore") {
      const behind = await behindKeys(db, keys);
      if (behind.length === 0) {
        context.log("The database isn't behind what this instance has seen; nothing to accept.");
        return EXIT_CODES.ok;
      }
      for (const entry of behind)
        context.log(`  ${entry.key}: the database has ${entry.database}, this instance saw ${entry.seen}`);
      if (!command.yes) {
        context.error("Nothing changed. Run it again with --yes to accept the database as it is now.");
        return EXIT_CODES.refused;
      }
      await acceptRestore(db, keys, command.by);
      context.log(`Accepted the restore for ${behind.length} state key(s). Recorded in the audit log.`);
      return EXIT_CODES.ok;
    }
    if (command.command === "rotate") {
      const result = await rotateTrust(db, runtime, { log: context.log });
      context.log(
        `Now on key version ${result.version}: ${result.resealed} record(s) sealed, ${result.reencrypted} polic${result.reencrypted === 1 ? "y" : "ies"} encrypted.`,
      );
      if (result.skipped) {
        context.error(
          `${result.skipped} record(s) or group(s) didn't verify and stayed on their old version; run \`core-platform trust verify\`.`,
        );
      }
      context.log("Keep the old key in every keyring until `core-platform trust status` shows nothing left on it.");
      context.log(`Backends pin the new root public value too: ${rootPublicValue(keys.current)}`);
      return result.skipped ? EXIT_CODES.failed : EXIT_CODES.ok;
    }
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
    context.log(`Key source: ${keySource(runtime)}`);
    const role = await databaseRoleProblem(db as never);
    if (role) context.log(`${role} If this command is running as the migration role, that's as it should be.`);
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
    const tables = await extensionTableStatus(db, keys);
    if (tables.recorded.length) context.log(`Extension tables under seal: ${tables.recorded.join(", ")}`);
    const tablesProblem = extensionTablesProblem(tables);
    if (tablesProblem) context.error(tablesProblem);
    if (state.protectedAt) {
      const counts = await sealsByVersion(db);
      context.log(
        `Records sealed by version: ${
          [...counts]
            .sort(([a], [b]) => a - b)
            .map(([version, count]) => `${version}: ${count}`)
            .join(", ") || "none"
        }`,
      );
      // An older version stays in the keyring for audit segments and passwords, but needn't vouch for access records.
      const sealed = await accessRecordsByVersion(db);
      const lowest = Math.min(keys.current.version, ...sealed.keys());
      if (keys.minSealVersion > 1) {
        context.log(`Access records sealed under a key version below ${keys.minSealVersion} are refused.`);
      }
      if (lowest > keys.minSealVersion) {
        context.log(
          `No access record is sealed under a key version below ${lowest}. Set CORE_PLATFORM_SEAL_MIN_VERSION=${lowest} for every process, so an older key can no longer seal one; keep the older keys in the keyring while the counts above show them in use.`,
        );
      }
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

/** What `trust status` says the key came from: the setting or file, the key service, or a custom provider. */
function keySource(runtime: TrustRuntime): string {
  if (runtime.provider.id !== "environment") return `custom (${runtime.provider.id})`;
  return runtime.provider.source?.() ?? "environment";
}

/** Standard input, for `--backend-key -`. */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").trim();
}
