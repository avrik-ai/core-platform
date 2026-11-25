/** Memberships, teams, service accounts and Apps written with SQL grant nothing. */
import { describe, expect, it } from "vitest";

import { newId } from "../../../../src/db/ids.ts";
import { asServiceAccount, asUser, builtInRole, createTestAuthz, project, worlds } from "../../authz/helpers.ts";
import { migratedDatabase } from "../../helpers.ts";
import { forgetRecentTamper, tamperAlerts } from "./support.ts";

describe("attack: memberships and Apps written with SQL", () => {
  const database = migratedDatabase();
  const { world, assign, make } = worlds(database);

  it("a membership, team membership or service account inserted with SQL locks the org", async () => {
    forgetRecentTamper();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    const team = await make.team(org.id);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), team: team.id });
    const outsider = await make.user();
    await database().tamper("insert into core_platform.org_members (id, org_id, user_id) values ($1, $2, $3)", [
      newId(),
      org.id,
      outsider.id,
    ]);
    await database().tamper(
      "insert into core_platform.team_members (id, team_id, org_id, user_id) values ($1, $2, $3, $4)",
      [newId(), team.id, org.id, outsider.id],
    );
    expect(await asUser(authz, outsider, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    expect(await tamperAlerts(database(), { orgId: String(org.id), check: "digest" })).not.toEqual([]);
  });

  it("a suspended member reinstated with SQL stays without access", async () => {
    forgetRecentTamper();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, appA } = await world();
    const person = await make.user();
    const member = await make.orgMember(org.id, person.id, { status: "suspended" });
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: person.id });
    await database().tamper("update core_platform.org_members set status = 'active' where id = $1", [member.id]);
    expect(await asUser(authz, person, org.id).check("demo:project:read", project("p1", appA.id))).toBe(false);
    expect(await tamperAlerts(database(), { orgId: String(org.id), table: "org_members" })).not.toEqual([]);
  });

  it("a service account enabled with SQL, or a module turned on in an App, grants nothing", async () => {
    forgetRecentTamper();
    const { authz } = createTestAuthz(database());
    await authz.syncBuiltIns();
    const { org, user, appA } = await world();
    const account = await make.serviceAccount(org.id, { status: "disabled" });
    await assign({ org: org.id, role: builtInRole("demo:viewer"), serviceAccount: account.id });
    await database().tamper("update core_platform.service_accounts set status = 'active' where id = $1", [account.id]);
    expect(await asServiceAccount(authz, account, org.id).check("demo:project:read", project("p1", appA.id))).toBe(
      false,
    );
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    const off = await make.app(org.id, { enabled_modules: [] });
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", off.id))).toBe(false);
    await database().tamper(`update core_platform.apps set enabled_modules = '["demo"]' where id = $1`, [off.id]);
    expect(await asUser(authz, user, org.id).check("demo:project:read", project("p1", off.id))).toBe(false);
    expect(await tamperAlerts(database(), { orgId: String(org.id), table: "apps" })).not.toEqual([]);
  });
});
