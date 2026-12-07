/**
 * The `core-platform` command. In the published package, scripts/build-cli.ts compiles this to dist/cli.mjs and
 * replaces __DEFAULT_THEME_CSS__ with the default stylesheet, so the CLI needs no other file.
 */

import { AUDIT_USAGE, isAuditCommand } from "../src/tools/audit-usage.ts";
import { AUTH_USAGE, isAuthCommand } from "../src/tools/auth-usage.ts";
import { AUTHZ_USAGE, isAuthzCommand } from "../src/tools/authz-usage.ts";
import { checkBrandConfig, runBrandCheck } from "../src/tools/brand-check/check.ts";
import { DB_USAGE, EXIT_CODES } from "../src/tools/db-usage.ts";
import { DIRECTORY_USAGE, isDirectoryCommand } from "../src/tools/directory-usage.ts";
import { isKeysCommand, KEYS_USAGE } from "../src/tools/keys-usage.ts";
import { isLicenseCommand, LICENSE_USAGE } from "../src/tools/license-usage.ts";
import { isScimCommand, SCIM_USAGE } from "../src/tools/scim-usage.ts";
import { isTrustCommand, TRUST_USAGE } from "../src/tools/trust-usage.ts";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

declare const __DEFAULT_THEME_CSS__: string | undefined;

const USAGE = `Usage:
${["core-platform brand check <file> [--allow-contrast-failures] [--config <brand.json> [--public <dir>]]", DB_USAGE, AUTH_USAGE, AUTHZ_USAGE, DIRECTORY_USAGE, SCIM_USAGE, AUDIT_USAGE, KEYS_USAGE, LICENSE_USAGE, TRUST_USAGE].join("\n")}`;

/** Shipped in the package at <package root>/src/db/migrations, one level up from both bin/ and dist/. */
const MIGRATIONS_FOLDER = resolve(import.meta.dirname, "../src/db/migrations");

function defaultThemeCss() {
  if (typeof __DEFAULT_THEME_CSS__ === "string") return __DEFAULT_THEME_CSS__;
  return readFileSync(resolve(import.meta.dirname, "../src/ui/styles/globals.css"), "utf8");
}

function brandCheck(args: string[]): number {
  const allowContrastFailures = args.includes("--allow-contrast-failures");
  const configAt = args.indexOf("--config");
  const config = configAt >= 0 ? args[configAt + 1] : undefined;
  const publicAt = args.indexOf("--public");
  const publicDir = publicAt >= 0 ? args[publicAt + 1] : "public";
  const file = args.find(
    (arg, index) => !arg.startsWith("--") && args[index - 1] !== "--config" && args[index - 1] !== "--public",
  );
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
  const result = runBrandCheck({ css, defaults: defaultThemeCss(), allowContrastFailures });
  const findings = [...result.findings];
  let exitCode = result.exitCode;
  if (config) {
    // Feature 007: the brand's other fields, from a JSON copy of what defineBrand takes.
    try {
      const brand = JSON.parse(readFileSync(config, "utf8"));
      const more = checkBrandConfig({
        brand,
        css,
        exists: (path) => existsSync(resolve(publicDir ?? "public", `.${path}`)),
      });
      findings.push(...more);
      if (more.some((finding) => finding.severity === "error") && exitCode === 0) exitCode = 1;
    } catch {
      console.error(`Could not read ${config}`);
      return 2;
    }
  }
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
  if (isScimCommand(args)) {
    if (args.includes("--help")) {
      console.error(SCIM_USAGE);
      return EXIT_CODES.usage;
    }
    const { parseScimArgs, runScimCommand } = await import("../src/tools/scim-cli.ts");
    const command = parseScimArgs(args, process.env);
    if ("error" in command) {
      console.error(`${command.error}\n\n${SCIM_USAGE}`);
      return EXIT_CODES.usage;
    }
    return runScimCommand(command, { log: console.log, error: console.error });
  }
  if (isAuditCommand(args)) {
    if (args.includes("--help")) {
      console.error(AUDIT_USAGE);
      return EXIT_CODES.usage;
    }
    const { parseAuditArgs, runAuditCommand } = await import("../src/tools/audit-cli.ts");
    const command = parseAuditArgs(args, process.env);
    if ("error" in command) {
      console.error(`${command.error}\n\n${AUDIT_USAGE}`);
      return EXIT_CODES.usage;
    }
    return runAuditCommand(command, { log: console.log, error: console.error });
  }
  if (isKeysCommand(args)) {
    if (args.includes("--help")) {
      console.error(KEYS_USAGE);
      return EXIT_CODES.usage;
    }
    const { parseKeysArgs, runKeysCommand } = await import("../src/tools/keys-cli.ts");
    const command = parseKeysArgs(args, process.env);
    if ("error" in command) {
      console.error(`${command.error}\n\n${KEYS_USAGE}`);
      return EXIT_CODES.usage;
    }
    return runKeysCommand(command, { log: console.log, error: console.error });
  }
  if (isLicenseCommand(args)) {
    if (args.includes("--help")) {
      console.error(LICENSE_USAGE);
      return EXIT_CODES.usage;
    }
    const { parseLicenseArgs, runLicenseCommand } = await import("../src/tools/license-cli.ts");
    const command = parseLicenseArgs(args, process.env);
    if ("error" in command) {
      console.error(`${command.error}\n\n${LICENSE_USAGE}`);
      return EXIT_CODES.usage;
    }
    return runLicenseCommand(command, { log: console.log, error: console.error });
  }
  if (isTrustCommand(args)) {
    if (args.includes("--help")) {
      console.error(TRUST_USAGE);
      return EXIT_CODES.usage;
    }
    const { parseTrustArgs, runTrustCommand } = await import("../src/tools/trust-cli.ts");
    const command = parseTrustArgs(args, process.env);
    if ("error" in command) {
      console.error(`${command.error}\n\n${TRUST_USAGE}`);
      return EXIT_CODES.usage;
    }
    return runTrustCommand(command, { log: console.log, error: console.error });
  }
  console.error(USAGE);
  return 2;
}

process.exit(await main(process.argv.slice(2)));
