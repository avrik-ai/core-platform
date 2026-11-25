/**
 * Changes that leave every remaining record valid: a record deleted, or an old copy put back. The org's signed
 * statement no longer adds up, so the org locks; other orgs keep working; and concurrent platform writes never
 * look like tampering.
 */
import { describe, expect, it } from "vitest";

import { loadVerifiedState } from "../../../src/server/trust/state.ts";
import { asUser, builtInRole, createTestAuthz, project, worlds } from "../authz/helpers.ts";
import { migratedDatabase, testTrust } from "../helpers.ts";
import { forgetRecentTamper, restart, tamperAlerts } from "./attacks/support.ts";

describe("deleted and restored records", () => {
  const database = migratedDatabase();
  const { world, assign, make } = worlds(database);

  it("a record deleted with SQL locks its org, and other orgs keep working", async () => {
    forgetRecentTamper();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const first = await world();
    const second = await world();
    await assign({ org: first.org.id, role: builtInRole("demo:viewer"), user: first.user.id });
    await assign({ org: second.org.id, role: builtInRole("demo:viewer"), user: second.user.id });
    const team = await make.team(first.org.id);
    await database().tamper("delete from core_platform.teams where id = $1", [team.id], { triggersOff: true });
    restart(database());
    const { authz: later } = createTestAuthz(database());
    expect(await asUser(later, first.user, first.org.id).check("demo:project:read", project("p1", first.appA.id))).toBe(
      false,
    );
    expect(
      await asUser(later, second.user, second.org.id).check("demo:project:read", project("p1", second.appA.id)),
    ).toBe(true);
    expect(await tamperAlerts(database(), { orgId: String(first.org.id), check: "digest" })).not.toEqual([]);
  });

  it("an assignment put back after it was revoked, seal and all, grants nothing", async () => {
    forgetRecentTamper();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    const assignment = await assign({ org: org.id, role: builtInRole("demo:editor"), user: user.id });
    const [saved] = await database().query("select * from core_platform.role_assignments where id = $1", [
      assignment.id,
    ]);
    await database().query("delete from core_platform.role_assignments where id = $1", [assignment.id]);
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    const row = saved as Record<string, unknown>;
    await database().tamper(
      `insert into core_platform.role_assignments (id, org_id, role_id, principal_type, user_id, created_at, seal)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [row.id, row.org_id, row.role_id, row.principal_type, row.user_id, row.created_at, row.seal],
    );
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    expect(await tamperAlerts(database(), { orgId: String(org.id), check: "digest" })).not.toEqual([]);
  });

  it("concurrent platform changes to one org keep its statement right", async () => {
    const { org } = await world();
    const people = await Promise.all(Array.from({ length: 20 }, () => make.user()));
    await Promise.all(people.map((person) => make.orgMember(org.id, person.id)));
    const state = await loadVerifiedState(database().db as never, await testTrust.keys(), `org:${org.id}`, {
      report: false,
    });
    expect(state.locked).toBeNull();
    expect(state.failures).toEqual([]);
    // The world's own member and the twenty.
    expect(state.rows.get("org_members")?.length).toBe(21);
  });
});
