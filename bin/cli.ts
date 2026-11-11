/**
 * The `core-platform` command. In the published package, scripts/build-cli.ts compiles this to dist/cli.mjs and
 * replaces __DEFAULT_THEME_CSS__ with the default stylesheet, so the CLI needs no other file.
 */

import { AUTH_USAGE, isAuthCommand } from "../src/tools/auth-usage.ts";
import { AUTHZ_USAGE, isAuthzCommand } from "../src/tools/authz-usage.ts";
import { runBrandCheck } from "../src/tools/brand-check/check.ts";
import { DB_USAGE, EXIT_CODES } from "../src/tools/db-usage.ts";
import { DIRECTORY_USAGE, isDirectoryCommand } from "../src/tools/directory-usage.ts";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

declare const __DEFAULT_THEME_CSS__: string | undefined;

const USAGE = `Usage:
${["core-platform brand check <file> [--allow-contrast-failures]", DB_USAGE, AUTH_USAGE, AUTHZ_USAGE, DIRECTORY_USAGE].join("\n")}`;

/** Shipped in the package at <package root>/src/db/migrations, one level up from both bin/ and dist/. */
const MIGRATIONS_FOLDER = resolve(import.meta.dirname, "../src/db/migrations");

function defaultThemeCss() {
  if (typeof __DEFAULT_THEME_CSS__ === "string") return __DEFAULT_THEME_CSS__;
  return readFileSync(resolve(import.meta.dirname, "../src/ui/styles/globals.css"), "utf8");
}

function brandCheck(args: string[]): number {
  const allowContrastFailures = args.includes("--allow-contrast-failures");
  const file = args.find((arg) => !arg.startsWith("--"));
  if (!file) {
    console.error(USAGE);
    return 2;
  }
  let css: string;
  try {
    css = readFileSync(file, "utf8");
  } catch {
    console.error(`Could not read ${file}`);
    return 2;
  }
  const { exitCode, findings } = runBrandCheck({ css, defaults: defaultThemeCss(), allowContrastFailures });
  for (const finding of findings) {
    const write = finding.severity === "error" ? console.error : console.log;
    write(`${finding.severity}: ${finding.message}`);
  }
  if (findings.length === 0) console.log(`${file}: no problems found`);
  return exitCode;
}

async function main(args: string[]): Promise<number> {
  if (args[0] === "brand" && args[1] === "check") return brandCheck(args.slice(2));
  if (args[0] === "migrate" || args[0] === "seed") {
    if (args.includes("--help")) {
      console.error(USAGE);
      return EXIT_CODES.usage;
    }
    // Loaded only for database commands: src/db needs tsx or the bundle, and brand check runs with plain Node.
    const { parseDbArgs, runDbCommand } = await import("../src/tools/db-cli.ts");
    const command = parseDbArgs(args, process.env);
    if ("error" in command) {
      console.error(`${command.error}\n\n${USAGE}`);
      return EXIT_CODES.usage;
    }
    return runDbCommand(command, {
      migrationsFolder: MIGRATIONS_FOLDER,
      env: process.env,
      log: console.log,
      error: console.error,
    });
  }
  if (isAuthCommand(args)) {
    if (args.includes("--help")) {
      console.error(AUTH_USAGE);
      return EXIT_CODES.usage;
    }
    // Loaded only for these commands, like the database commands.
    const { parseAuthArgs, runAuthCommand } = await import("../src/tools/auth-cli.ts");
    const command = parseAuthArgs(args, process.env);
    if ("error" in command) {
      console.error(`${command.error}\n\n${AUTH_USAGE}`);
      return EXIT_CODES.usage;
    }
    return runAuthCommand(command, { log: console.log, error: console.error });
  }
  if (isAuthzCommand(args)) {
    if (args.includes("--help")) {
      console.error(AUTHZ_USAGE);
      return EXIT_CODES.usage;
    }
    // Loaded only for these commands: they need the database, the server modules and cedar-wasm.
    const { parseAuthzArgs, runAuthzCommand } = await import("../src/tools/authz-cli.ts");
    const command = parseAuthzArgs(args, process.env);
    if ("error" in command) {
      console.error(`${command.error}\n\n${AUTHZ_USAGE}`);
      return EXIT_CODES.usage;
    }
    return runAuthzCommand(command, { log: console.log, error: console.error });
  }
  if (isDirectoryCommand(args)) {
    if (args.includes("--help")) {
      console.error(DIRECTORY_USAGE);
      return EXIT_CODES.usage;
    }
    const { parseDirectoryArgs, runDirectoryCommand } = await import("../src/tools/directory-cli.ts");
    const command = parseDirectoryArgs(args, process.env);
    if ("error" in command) {
      console.error(`${command.error}\n\n${DIRECTORY_USAGE}`);
      return EXIT_CODES.usage;
    }
    return runDirectoryCommand(command, { log: console.log, error: console.error });
  }
  console.error(USAGE);
  return 2;
}

process.exit(await main(process.argv.slice(2)));
