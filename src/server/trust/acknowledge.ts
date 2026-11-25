/**
 * Resolving an org's tamper alerts once its records verify again (docs/security.md). Someone who may manage the org
 * acknowledges them; while any record still fails, they stay open.
 */
import "server-only";

import { readContextOf } from "../audit/records";
import { recordAuditEvent } from "../audit/write";
import { CorePlatformAdminError } from "../auth/admin";
import { type Access, actorOf } from "../authz/access";
import { forgetTamperSummary, TAMPER_RESOLVED } from "./alerts";
import { loadVerifiedState } from "./state";
import { keysOf } from "./verify";

export async function acknowledgeTamper(access: Access): Promise<{ resolved: true }> {
  const orgId = access.identity.orgId;
  if (!orgId || !(await access.check("platform:org:manage", { type: "platform::Org" }))) {
    throw new CorePlatformAdminError("not-found", "Not found");
  }
  const { db } = readContextOf(access);
  const state = await loadVerifiedState(db, await keysOf(db), `org:${orgId}`, { report: false });
  if (state.locked || state.failures.length > 0) {
    throw new CorePlatformAdminError(
      "invalid",
      "Some of the org's records still don't verify. Ask the installation's operator to repair them first.",
    );
  }
  await recordAuditEvent(db, {
    action: TAMPER_RESOLVED,
    orgId,
    actor: actorOf(access.identity),
    source: "console",
    details: { by: "acknowledgement" },
  });
  forgetTamperSummary(orgId);
  return { resolved: true };
}
