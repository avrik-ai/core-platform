/**
 * For the attack tests: each change is made as someone with database access but not the installation key would make
 * it (`TestDatabase.tamper`, with the sealing triggers bypassed), then the test tries to use what it would grant.
 */
import { forgetRecentTamper, TAMPER_DETECTED } from "../../../../src/server/trust/alerts.ts";
import { forgetVerifiedStates } from "../../../../src/server/trust/state.ts";
import type { TestDatabase } from "../../helpers.ts";

export { forgetRecentTamper };

/**
 * As a console restart would: forget the states this process verified. A change made with SQL to a table whose
 * changes don't move the version counter is only read again then, or at the platform's next change under its key;
 * until then the verified copy is used, so the change grants nothing either way.
 */
export function restart(database: TestDatabase): void {
  forgetVerifiedStates(database.db);
}

/** The tamper alerts recorded so far, newest last. Alerts are written in the background, so this waits briefly. */
export async function tamperAlerts(
  database: TestDatabase,
  where: { orgId?: string; check?: string | RegExp; table?: string } = {},
): Promise<{ org_id: string | null; resource_type: string | null; details: Record<string, unknown> }[]> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const rows = await database.query<{
      org_id: string | null;
      resource_type: string | null;
      details: Record<string, unknown>;
    }>("select org_id, resource_type, details from core_platform.audit_log where action = $1 order by at", [
      TAMPER_DETECTED,
    ]);
    const matching = rows.filter(
      (row) =>
        (where.orgId === undefined || row.org_id === where.orgId) &&
        (where.table === undefined || row.details.recordKind === where.table) &&
        (where.check === undefined ||
          (typeof where.check === "string"
            ? row.details.check === where.check
            : where.check.test(String(row.details.check)))),
    );
    if (matching.length) return matching;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return [];
}
