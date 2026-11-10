/**
 * Decision records (004 task T025, FR-032, research R14): one record per single check with its determining policies
 * and their names; one record per batch, capped at 200 items, denied when any item is.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { migratedDatabase } from "../helpers.ts";
import { asUser, builtInRole, createTestAuthz, decisionRecords, project, type TestAuthz, worlds } from "./helpers.ts";

describe("decision records", () => {
  const database = migratedDatabase();
  const { world, assign } = worlds(database);
  let setup: TestAuthz;
  beforeAll(async () => {
    setup = createTestAuthz(database());
    await setup.authz.syncBuiltIns();
  });

  it("records a single check with its determining policies and names", async () => {
    const { org, user, appA } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    await asUser(setup.authz, user, org.id).check("demo:project:read", project("p1", appA.id));
    const [record] = await decisionRecords(database, org.id);
    expect(record).toMatchObject({
      action: "demo:project:read",
      decision: "allow",
      resource_type: "demo::Project",
      resource_id: "p1",
      actor_id: String(user.id),
      source: "console",
    });
    expect(record?.determining_policies).toHaveLength(1);
    expect(record?.details.reasons).toEqual([
      {
        policy: record?.determining_policies[0],
        kind: "rule",
        role: "Demo Viewer",
        permissionSet: "Demo Viewer",
        rule: expect.stringContaining("Allow: View projects"),
      },
    ]);
    expect(record?.details.via).toBe("session");
  });

  it("records a batch as one record, capped at 200 items, denied when any item is", async () => {
    const { org, user, appA, appB } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id, app: appA.id });
    const items = Array.from({ length: 250 }, (_, i) => project(`p${i}`, i === 7 ? appB.id : appA.id));
    const allowed = await asUser(setup.authz, user, org.id).filter("demo:project:read", items, (item) => item);
    expect(allowed).toHaveLength(249);
    const records = await decisionRecords(database, org.id);
    expect(records).toHaveLength(2);
    expect(records.map((record) => (record.details.items as unknown[]).length)).toEqual([200, 50]);
    expect(records.map((record) => record.decision)).toEqual(["deny", "allow"]);
  });
});
