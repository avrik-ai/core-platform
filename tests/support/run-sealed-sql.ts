/**
 * For the end-to-end suites: sends a write to the sealed-SQL server (sealed-sql.ts), so rows set up with SQL are sealed
 * as the console expects. Reads don't need it.
 */
import { TEST_MASTER_KEY } from "../fixtures/trust/test-key";

/** The port playwright.config.ts starts the sealed-SQL server on. */
export const SEALED_SQL_PORT = 3399;

/** What the sealed-SQL server needs in its environment: the key the console runs with. */
export const sealedSqlServer = {
  command: "./node_modules/.bin/tsx --conditions=react-server tests/support/sealed-sql.ts",
  url: `http://127.0.0.1:${SEALED_SQL_PORT}/ready`,
  env: { SEALED_SQL_PORT: String(SEALED_SQL_PORT), CORE_PLATFORM_MASTER_KEY: TEST_MASTER_KEY },
};

export function isWrite(text: string): boolean {
  return /^\s*(insert|update|delete|with|merge)\b/i.test(text);
}

export async function runSealedSql<Row>(url: string, text: string, values: unknown[]): Promise<Row[]> {
  const response = await fetch(`http://127.0.0.1:${SEALED_SQL_PORT}/sql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url, text, values }),
  });
  if (!response.ok) throw new Error(await response.text());
  return (await response.json()) as Row[];
}
