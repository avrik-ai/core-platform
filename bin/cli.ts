/**
 * The `core-platform` command. In the published package, scripts/build-cli.ts compiles this to dist/cli.mjs and
 * replaces __DEFAULT_THEME_CSS__ with the default stylesheet, so the CLI needs no other file.
 */

import { runBrandCheck } from "../src/tools/brand-check/check.ts";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

declare const __DEFAULT_THEME_CSS__: string | undefined;

const USAGE = "Usage: core-platform brand check <file> [--allow-contrast-failures]";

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

function main(args: string[]): number {
  if (args[0] === "brand" && args[1] === "check") return brandCheck(args.slice(2));
  console.error(USAGE);
  return 2;
}

process.exit(main(process.argv.slice(2)));
