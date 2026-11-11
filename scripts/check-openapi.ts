/**
 * Fails on a breaking change to the versioned API without a major changeset (feature 008, FR-027, research R15). It
 * compares main's src/api/openapi.json with this one using oasdiff, in its pinned image, so nothing is installed.
 * Additions pass. When main has no document yet, there's nothing to break.
 *
 * History comes from CORE_PLATFORM_GIT_DIR when it's set, because `pnpm ci:local` checks a copy with no history.
 *
 * Usage: node scripts/check-openapi.ts
 */

import { pendingBump, type VersionBump } from "./check-public-api.ts";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const OASDIFF_IMAGE = "tufin/oasdiff:v1.34.1";
const DOCUMENT = "src/api/openapi.json";
const root = resolve(import.meta.dirname, "..");

export type Breaking = { breaking: boolean; output: string };

/** Runs oasdiff's breaking-change check on two documents, read-only, as the caller's user. */
export function compareDocuments(base: string, current: string): Breaking {
  const folder = mkdtempSync(join(tmpdir(), "core-platform-openapi-"));
  try {
    writeFileSync(join(folder, "base.json"), base);
    writeFileSync(join(folder, "current.json"), current);
    const user = typeof process.getuid === "function" ? [`--user`, `${process.getuid()}:${process.getgid?.()}`] : [];
    const result = spawnSync(
      "docker",
      [
        "run",
        "--rm",
        ...user,
        "-v",
        `${folder}:/specs:ro`,
        "-w",
        "/specs",
        OASDIFF_IMAGE,
        "breaking",
        "--fail-on",
        "ERR",
        "base.json",
        "current.json",
      ],
      { encoding: "utf8" },
    );
    if (result.error) throw result.error;
    if (result.status !== 0 && result.status !== 1) {
      throw new Error(`oasdiff failed (exit ${result.status}): ${result.stderr || result.stdout}`);
    }
    return { breaking: result.status === 1, output: `${result.stdout}${result.stderr}`.trim() };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The verdict for a comparison: breaking changes need a major changeset. */
export function verdict(result: Breaking, bump: VersionBump): string | null {
  if (!result.breaking || bump === "major") return null;
  return `The API has breaking changes, and the pending changesets aren't major (FR-027):\n${result.output}`;
}

function baseDocument(): string | null {
  const gitDir = process.env.CORE_PLATFORM_GIT_DIR;
  const args = ["show", `main:${DOCUMENT}`];
  const result = spawnSync("git", gitDir ? ["--git-dir", gitDir, ...args] : args, { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout : null;
}

function main() {
  const base = baseDocument();
  if (base === null) {
    console.log("check-openapi: main has no API document yet, so nothing can break");
    return;
  }
  const problem = verdict(compareDocuments(base, readFileSync(resolve(root, DOCUMENT), "utf8")), pendingBump());
  if (problem) {
    console.error(`check-openapi: ${problem}`);
    process.exit(1);
  }
  console.log("check-openapi: no breaking changes, or a major changeset covers them");
}

if (import.meta.main) main();
