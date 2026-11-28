/**
 * Whether the installation is protected (docs/security.md, section 3). The database records it in
 * `trust_meta.protected_at`, but someone with database access could clear that, so it isn't the only answer:
 *
 * - Recorded key versions mean it too. They are written only when an installation becomes protected, so a process
 *   that starts after the row was cleared, such as an operator's command, still checks everything.
 * - Once this process has seen a database protected, it treats it as protected for as long as it runs, whatever the
 *   database says later.
 *
 * A cleared row is refused by a trigger too, and `trust upgrade` won't seal or sign what changed meanwhile.
 */
import "server-only";

import { sql } from "drizzle-orm";

type Executor = { execute: (query: ReturnType<typeof sql>) => Promise<{ rows: unknown[] }> };

const known = new Set<string>();

export async function installationProtected(db: Executor): Promise<boolean> {
  const { rows } = await db.execute(
    sql`select exists (select 1 from core_platform.trust_meta where protected_at is not null)
                 or exists (select 1 from core_platform.trust_keys) as protected,
               current_database() as name`,
  );
  const row = rows[0] as { protected?: boolean; name?: string } | undefined;
  const name = String(row?.name ?? "");
  if (row?.protected) {
    known.add(name);
    return true;
  }
  return known.has(name);
}

/** For tests: forget which databases this process has seen protected. */
export function forgetProtection(): void {
  known.clear();
}
