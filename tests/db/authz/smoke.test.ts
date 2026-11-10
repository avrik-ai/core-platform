/**
 * The foundation end to end against real Postgres (004 Phase 2 checkpoint): the built-in sync, a snapshot, a decision
 * and its audit record.
 */
import { describe, expect, it } from "vitest";

import { migratedDatabase } from "../helpers.ts";
import { asUser, builtInRole, createTestAuthz, decisionRecords, project, worlds } from "./helpers.ts";

describe("authorization foundation", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);

  it("syncs built-ins, decides from the database and records the decision", async () => {
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    const access = asUser(authz, user, org.id);
    expect(await access.check("demo:project:read", project("p1", appA.id))).toBe(false);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    expect(await access.check("demo:project:read", project("p1", appA.id))).toBe(true);
    expect(await access.check("demo:project:update", project("p1", appA.id))).toBe(false);
    const records = await decisionRecords(database, org.id);
    expect(records.map((record) => record.decision)).toEqual(["deny", "allow", "deny"]);
    expect(records[1]?.determining_policies).toHaveLength(1);
    expect(records[1]?.details.reasons).toEqual([
      expect.objectContaining({ kind: "rule", role: "Demo Viewer", permissionSet: "Demo Viewer" }),
    ]);
  });

  it("writes nothing on a second sync", async () => {
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const before = await database().query(
      "select key, version from core_platform.authz_versions where key = 'builtins'",
    );
    const { authz: again } = createTestAuthz(database());
    await again.syncBuiltIns();
    expect(
      await database().query("select key, version from core_platform.authz_versions where key = 'builtins'"),
    ).toEqual(before);
  });
});
