/** Role assignments changed with SQL grant nothing. */
import { describe, expect, it } from "vitest";

import { newId } from "../../../../src/db/ids.ts";
import { asUser, builtInRole, createTestAuthz, project, worlds } from "../../authz/helpers.ts";
import { migratedDatabase } from "../../helpers.ts";
import { forgetRecentTamper, tamperAlerts } from "./support.ts";

describe("attack: role assignments written with SQL", () => {
  const database = migratedDatabase();
  const { world, assign, make } = worlds(database);

  it("an assignment inserted with SQL grants nothing, and the org's records are reported", async () => {
    forgetRecentTamper();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    await database().tamper(
      `insert into core_platform.role_assignments (id, org_id, role_id, principal_type, user_id)
       values ($1, $2, $3, 'user', $4)`,
      [newId(), org.id, builtInRole("platform:org-owner"), user.id],
    );
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    expect(await asUser(authz, user, org.id).check("platform:org:manage", { type: "platform::Org" })).toBe(false);
    expect(await tamperAlerts(database(), { orgId: String(org.id), check: "digest" })).not.toEqual([]);
  });

  it("an assignment moved to someone else with SQL grants neither of them anything", async () => {
    forgetRecentTamper();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    const other = await make.user();
    await make.orgMember(org.id, other.id);
    const assignment = await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(true);
    await database().tamper("update core_platform.role_assignments set user_id = $2 where id = $1", [
      assignment.id,
      other.id,
    ]);
    expect(await asUser(authz, other, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    expect(await tamperAlerts(database(), { orgId: String(org.id), table: "role_assignments" })).not.toEqual([]);
  });

  it("a copy of someone's assignment, seal and all, made for another person grants nothing", async () => {
    forgetRecentTamper();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    const other = await make.user();
    await make.orgMember(org.id, other.id);
    const assignment = await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    await database().tamper(
      `insert into core_platform.role_assignments (id, org_id, role_id, principal_type, user_id, seal)
       select $2, org_id, role_id, principal_type, $3, seal from core_platform.role_assignments where id = $1`,
      [assignment.id, newId(), other.id],
    );
    expect(await asUser(authz, other, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    expect(await tamperAlerts(database(), { orgId: String(org.id) })).not.toEqual([]);
  });
});
