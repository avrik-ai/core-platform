/** Tamper alerts: what they record, how often, and who can see and resolve them. */
import { describe, expect, it, vi } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { acknowledgeTamper } from "../../../src/server/trust/acknowledge.ts";
import { forgetRecentTamper, recordTamper, TAMPER_DETECTED, tamperSummary } from "../../../src/server/trust/alerts.ts";
import { asUser, builtInRole, createTestAuthz, worlds } from "../authz/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { tamperAlerts } from "./attacks/support.ts";

describe("tamper alerts", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);

  it("record what failed and where, never a value, at most once an hour, with one log line each", async () => {
    forgetRecentTamper();
    const org = newId();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (let i = 0; i < 100; i++) {
      recordTamper(database().db, {
        check: "seal-mismatch",
        table: "role_assignments",
        stateKey: `org:${org}`,
        recordId: "r1",
      });
    }
    const alerts = await tamperAlerts(database(), { orgId: org });
    expect(alerts).toHaveLength(1);
    expect(Object.keys(alerts[0]?.details ?? {}).sort()).toEqual(["check", "recordId", "recordKind", "stateKey"]);
    const lines = log.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("core-platform.tamper"));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string)).toMatchObject({ event: "core-platform.tamper", check: "seal-mismatch" });
    log.mockRestore();
  });

  it("are summarized for the shell, and resolved by someone who manages the org once records verify", async () => {
    forgetRecentTamper();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user } = await world();
    await database().query(
      `insert into core_platform.audit_log (id, kind, org_id, actor_type, action, source, details)
       values ($3, 'admin_change', $1, 'system', $2, 'core-platform', '{}')`,
      [org.id, TAMPER_DETECTED, newId()],
    );
    expect(await tamperSummary(database().db as never, String(org.id), Date.now() + 10_000)).toMatchObject({
      count: 1,
    });

    // A member who can't manage the org gets "not found".
    await expect(acknowledgeTamper(asUser(authz, user, org.id))).rejects.toMatchObject({ code: "not-found" });

    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    await expect(acknowledgeTamper(asUser(authz, user, org.id))).resolves.toEqual({ resolved: true });
    expect(await tamperSummary(database().db as never, String(org.id), Date.now() + 20_000)).toBeNull();
  });
});
