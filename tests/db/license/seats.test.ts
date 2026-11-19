/** Seats (feature 009 task T050, research R8, FR-029 to FR-034). */
import { describe, expect, it } from "vitest";

import { assignRole } from "../../../src/server/authz/admin.ts";
import { builtinId } from "../../../src/server/authz/builtins.ts";
import { inviteMembers } from "../../../src/server/directory/invitations.ts";
import { leaveOrg, removeMember } from "../../../src/server/directory/members.ts";
import { createProvisioningApi } from "../../../src/server/directory/provisioning.ts";
import { addTeamMembers, createTeam } from "../../../src/server/directory/teams.ts";
import { licenseView } from "../../../src/server/license/keys-store.ts";
import { assignSeat, releaseSeat } from "../../../src/server/license/seats.ts";
import { testExtension } from "../../extensions/test-extension.ts";
import { builtInRole, userIdentity, worlds } from "../authz/helpers.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { auditActions, code, licenseWorld } from "./helpers.ts";

describe("seats", () => {
  const database = migratedDatabase();
  const world = licenseWorld(database);
  const make = factories(database);
  const { assign } = worlds(database);

  async function withSeats(seats: number) {
    const w = world();
    const org = await w.org();
    await make.entitlement(org.org.id, { module_id: "reports", limits: { seats } });
    const member = async () => {
      const user = await make.user();
      await make.orgMember(org.org.id, user.id);
      await assign({ org: org.org.id, role: builtInRole("reports:viewer"), user: user.id });
      return user;
    };
    return { w, ...org, member };
  }
  const seatsOf = async (orgId: unknown) =>
    (
      await database().query<{ user_id: string }>(
        "select user_id from core_platform.module_seats where org_id = $1 order by assigned_at",
        [orgId],
      )
    ).map((row) => row.user_id);

  it("assigns a free seat once, refuses past the limit, a non-member and a module without seats", async () => {
    const { org, owner, asOwner, member } = await withSeats(1);
    const viewer = await member();
    await assignSeat(asOwner(), { moduleId: "reports", userId: String(viewer.id) });
    await assignSeat(asOwner(), { moduleId: "reports", userId: String(viewer.id) });
    expect(await seatsOf(org.id)).toEqual([viewer.id]);
    expect(await code(assignSeat(asOwner(), { moduleId: "reports", userId: String(owner.id) }))).toBe("seat-limit");
    const stranger = await make.user();
    expect(await code(assignSeat(asOwner(), { moduleId: "reports", userId: String(stranger.id) }))).toBe("not-found");
    expect(await code(assignSeat(asOwner(), { moduleId: "compliance", userId: String(owner.id) }))).toBe("invalid");
    await releaseSeat(asOwner(), { moduleId: "reports", userId: String(viewer.id) });
    expect(await seatsOf(org.id)).toEqual([]);
    expect((await auditActions(database, org.id, "seat.")).map((row) => [row.action, row.details])).toEqual([
      ["seat.assigned", { module: "reports", user: viewer.id }],
      ["seat.released", { module: "reports", user: viewer.id }],
    ]);
  });

  it("is not found for a Security Admin, and works for an Org Admin (feature 013)", async () => {
    const { owner, asAdmin, asSecurityAdmin } = await withSeats(2);
    const seat = { moduleId: "reports", userId: String(owner.id) };
    expect(await code(assignSeat(asSecurityAdmin(), seat))).toBe("not-found");
    expect(await code(releaseSeat(asSecurityAdmin(), seat))).toBe("not-found");
    expect(await code(assignSeat(asAdmin(), seat))).toBe("ok");
    expect(await code(releaseSeat(asAdmin(), seat))).toBe("ok");
  });

  it("gives the last seat to exactly one of two concurrent assignments", async () => {
    const { org, asOwner, member } = await withSeats(1);
    const [a, b] = [await member(), await member()];
    const results = await Promise.all([
      code(assignSeat(asOwner(), { moduleId: "reports", userId: String(a.id) })),
      code(assignSeat(asOwner(), { moduleId: "reports", userId: String(b.id) })),
    ]);
    expect(results.sort()).toEqual(["ok", "seat-limit"]);
    expect(await seatsOf(org.id)).toHaveLength(1);
  });

  it("releases seats with the membership, listed in the change's audit record", async () => {
    const { w, org, asOwner, member } = await withSeats(5);
    const removed = await member();
    const leaving = await member();
    for (const user of [removed, leaving])
      await assignSeat(asOwner(), { moduleId: "reports", userId: String(user.id) });
    await removeMember(asOwner(), { userId: String(removed.id), base: "active" });
    await leaveOrg(userIdentity(leaving, org.id), w.setup.cp.directory);
    expect(await seatsOf(org.id)).toEqual([]);
    const records = await database().query<{ action: string; details: Record<string, unknown> }>(
      `select action, details from core_platform.audit_log where org_id = $1 and action in
       ('platform:member:removed', 'platform:member:left') order by at`,
      [org.id],
    );
    expect(records).toEqual([
      { action: "platform:member:removed", details: { releasedSeats: ["reports"] } },
      { action: "platform:member:left", details: { releasedSeats: ["reports"] } },
    ]);
  });

  it("releases seats when provisioning ends someone's membership, and lists them (feature 012)", async () => {
    const { org, asOwner, member } = await withSeats(5);
    const user = await member();
    await assignSeat(asOwner(), { moduleId: "reports", userId: String(user.id) });
    // The identity provider deleted the person: provisioning ends their membership.
    const provisioning = createProvisioningApi(database().db as never, testExtension);
    await provisioning.endMember(String(org.id), String(user.id), "testext:conn-1");
    expect(await seatsOf(org.id)).toEqual([]);
    const [record] = await database().query(
      "select details from core_platform.audit_log where org_id = $1 and action = 'platform:provisioning:member-ended'",
      [org.id],
    );
    expect(JSON.stringify(record)).toContain("releasedSeats");
  });

  it("never refuses invitations, role assignments or team changes because of seats (FR-031)", async () => {
    const { org, owner, asOwner, member } = await withSeats(1);
    await assignSeat(asOwner(), { moduleId: "reports", userId: String(owner.id) });
    const viewerRole = builtinId("role", "reports:viewer");
    const invited = await inviteMembers(asOwner(), {
      emails: [`seat-${Date.now()}@example.com`],
      roles: [{ roleId: viewerRole, appId: null }],
    });
    expect(invited[0]?.outcome).toBe("invited");
    const other = await make.user();
    await make.orgMember(org.id, other.id);
    await assignRole(asOwner(), {
      roleId: builtinId("role", "reports:editor"),
      principal: { type: "user", id: String(other.id) },
      appId: null,
    });
    const team = await createTeam(asOwner(), { name: `Reporters ${Date.now()}` });
    await addTeamMembers(asOwner(), { id: team.id, userIds: [String((await member()).id)] });
    expect(await seatsOf(org.id)).toEqual([owner.id]);
  });

  it("keeps the earliest seats under a lowered limit, and marks the rest over it and unused seats", async () => {
    const { org, asOwner, member } = await withSeats(3);
    const users = [await member(), await member(), await member()];
    for (const user of users) await assignSeat(asOwner(), { moduleId: "reports", userId: String(user.id) });
    await database().query(
      "update core_platform.role_assignments set role_id = $3 where org_id = $1 and user_id = $2",
      [org.id, users[0]?.id, builtInRole("notes:viewer")],
    );
    await database().query("update core_platform.entitlements set limits = '{\"seats\": 2}' where org_id = $1", [
      org.id,
    ]);
    const seats = (await licenseView(asOwner())).modules.find((module) => module.moduleId === "reports")?.seats;
    expect(seats?.holders.map((holder) => [holder.userId, holder.overLimit, holder.unused])).toEqual([
      [users[0]?.id, false, true],
      [users[1]?.id, false, false],
      [users[2]?.id, true, false],
    ]);
  });

  it("keeps seats while the org is removed and after it's restored", async () => {
    const { org, owner, asOwner } = await withSeats(2);
    await assignSeat(asOwner(), { moduleId: "reports", userId: String(owner.id) });
    await database().query(
      "update core_platform.orgs set removed_at = now(), restorable_until = now() + interval '30 days' where id = $1",
      [org.id],
    );
    await database().query("update core_platform.orgs set removed_at = null, restorable_until = null where id = $1", [
      org.id,
    ]);
    expect(await seatsOf(org.id)).toEqual([owner.id]);
  });
});
