/**
 * DNS TXT records from a JSON file, `{ "<name>": ["<value>", …] }`, for the console end-to-end tests, where no real DNS
 * holds the domain verification records. The console uses it only with CONSOLE_E2E=1 and CONSOLE_E2E_DNS_FILE.
 */
import { readFileSync } from "node:fs";

export function dnsFileResolver(path: string): (name: string) => Promise<string[][]> {
  return async (name) => {
    let records: Record<string, string[]> = {};
    try {
      records = JSON.parse(readFileSync(path, "utf8")) as Record<string, string[]>;
    } catch {
      // No records published yet.
    }
    return (records[name] ?? []).map((value) => [value]);
  };
}
