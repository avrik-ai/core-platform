/**
 * For the end-to-end suites: runs a write through sealed-sql.ts in a child process, with the test key, so rows set up
 * with SQL are sealed as the console expects. Reads don't need it.
 */

import { TEST_MASTER_KEY } from "../fixtures/trust/test-key";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));

export function isWrite(text: string): boolean {
  return /^\s*(insert|update|delete|with|merge)\b/i.test(text);
}

export function runSealedSql<Row>(url: string, text: string, values: unknown[]): Promise<Row[]> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      `${root}node_modules/.bin/tsx`,
      ["--conditions=react-server", `${root}tests/support/sealed-sql.ts`],
      { cwd: root, env: { ...process.env, CORE_PLATFORM_MASTER_KEY: TEST_MASTER_KEY }, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) reject(new Error(stderr || error.message));
        else resolve(JSON.parse(stdout || "[]") as Row[]);
      },
    );
    child.stdin?.end(JSON.stringify({ url, text, values }));
  });
}
