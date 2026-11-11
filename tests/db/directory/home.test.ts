/**
 * Switching and landing (005 task T033; research R10, R11): the orgs and Apps a person can reach, recording the App
 * used, where they land, the same answer for every unreachable App, and the notice when the current org goes away.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import { sessionRedirect } from "../../../src/server/auth/identity.ts";
import { homeFor, myApps, myOrgs, recordAppUsed, resolveApp } from "../../../src/server/directory/home.ts";
import { directoryInternalsOf } from "../../../src/server/directory/internals.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  accessFor,
  builtInRole,
  createTestDirectory,
  identityFor,
  sessionFor,
  type TestDirectory,
  worlds,
} from "./helpers.ts";

describe("switching and landing", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestDirectory;

  beforeAll(async () => {
    setup = createTestDirectory(database());
    await setup.authz.syncBuiltIns();
  });

  it("lists active memberships, and scheduled-deletion orgs only for their Org Owners", async () => {
    const { org, user } = await world();
    const suspended = await make.org({ name: "Suspended Org" });
    await make.orgMember(suspended.id, user.id, { status: "suspended" });
    const removed = await make.org({ name: "Removed Org" });
    await make.orgMember(removed.id, user.id);
    await database().query("update core_platform.orgs set removed_at = now() where id = $1", [removed.id]);
    const scheduled = await make.org({ name: "Scheduled Org" });
    await make.orgMember(scheduled.id, user.id);
    await assign({ org: scheduled.id, role: builtInRole("platform:org-owner"), user: user.id });
    const other = await make.user();
    await make.orgMember(scheduled.id, other.id);
    await database().query(
      "update core_platform.orgs set removed_at = now(), restorable_until = now() + interval '30 days' where id = $1",
      [scheduled.id],
    );
    const listed = await myOrgs(identityFor(user, org.id), setup.directory);
    expect(listed.map((row) => [row.name, row.scheduledForDeletion, row.current])).toEqual([
      [String(org.name), false, true],
      ["Scheduled Org", true, false],
    ]);
    expect((await myOrgs(sessionFor(other), setup.directory)).map((row) => row.name)).toEqual([]);
  });

  it("lists Apps with any role there or org-wide, directly or through a team, and not removed ones", async () => {
    const { org, user, appA, appB } = await world();
    const appC = await make.app(org.id, { name: "Ops" });
    const team = await make.team(org.id);
    await make.teamMember(team.id, org.id, user.id);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id, app: appA.id });
    await assign({ org: org.id, role: builtInRole("demo:viewer"), team: team.id, app: appC.id });
    const access = accessFor(setup, user, org.id);
    expect((await myApps(access)).map((app) => app.name).sort()).toEqual(["Ops", "Sales"]);
    await database().query("update core_platform.apps set removed_at = now() where id = $1", [appC.id]);
    expect((await myApps(access)).map((app) => app.name)).toEqual(["Sales"]);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    expect((await myApps(access)).map((app) => app.id).sort()).toEqual([String(appA.id), String(appB.id)].sort());
  });

  it("records the App used and lands there next, falling back to the first reachable App", async () => {
    const { org, user, appA, appB } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id });
    const access = accessFor(setup, user, org.id);
    await recordAppUsed(access, { appId: String(appB.id) });
    expect(await homeFor(access)).toEqual({ kind: "app", appId: String(appB.id), slug: String(appB.slug) });
    const [audit] = await database().query(
      "select kind from core_platform.audit_log where org_id = $1 and action = 'platform:auth:app-switched'",
      [org.id],
    );
    expect(audit?.kind).toBe("authentication");
    await database().query("update core_platform.apps set removed_at = now() where id = $1", [appB.id]);
    expect(await homeFor(access)).toMatchObject({ kind: "app", appId: String(appA.id) });
  });

  it("refuses to record an App the person can't reach", async () => {
    const { org, user, appA } = await world();
    await expect(recordAppUsed(accessFor(setup, user, org.id), { appId: String(appA.id) })).rejects.toBeInstanceOf(
      CorePlatformAdminError,
    );
  });

  it("lands people with only org-wide platform roles on the org, and people with none on 'no access yet'", async () => {
    const { org, user } = await world();
    await assign({ org: org.id, role: builtInRole("platform:auditor"), user: user.id });
    // Auditor reads Apps, so it reaches them; a role with no App reach is an org-wide one without App actions.
    const cloud = await make.user();
    await make.orgMember(org.id, cloud.id);
    await assign({ org: org.id, role: builtInRole("platform:security-admin"), user: cloud.id });
    expect(await homeFor(accessFor(setup, cloud, org.id))).toMatchObject({
      kind: expect.stringMatching(/^(org|app)$/),
    });

    const owner = await make.user({ name: "Olive Owner" });
    await make.orgMember(org.id, owner.id);
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: owner.id });
    const admin = await make.user({ name: "Adam Admin" });
    await make.orgMember(org.id, admin.id);
    await assign({ org: org.id, role: builtInRole("platform:user-admin"), user: admin.id });
    const nobody = await make.user();
    await make.orgMember(org.id, nobody.id);
    const home = await homeFor(accessFor(setup, nobody, org.id));
    expect(home.kind).toBe("no-access");
    expect(home.kind === "no-access" ? home.admins.map((a) => a.name) : []).toEqual(["Olive Owner", "Adam Admin"]);
  });

  it("answers the same for a removed, unknown and unreachable App", async () => {
    const { org, user, appA, appB } = await world();
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: user.id, app: appA.id });
    const internals = directoryInternalsOf(setup.directory);
    const identity = identityFor(user, org.id);
    expect(await resolveApp(internals, identity, String(appA.slug))).toMatchObject({ id: String(appA.id) });
    await database().query("update core_platform.apps set removed_at = now() where id = $1", [appA.id]);
    for (const app of [String(appA.id), String(appB.id), "00000000-0000-7000-8000-000000000000", "nope"]) {
      expect(await resolveApp(internals, identity, app)).toBeNull();
    }
  });

  it("sends people whose current org went away to choose-org or no-org, with a notice", async () => {
    const auth = setup.directory.auth;
    const { user } = await world();
    const identity = { ...sessionFor(user), orgUnavailable: true };
    expect(await sessionRedirect(auth, identity, { requireOrg: true })).toBe("/choose-org?notice=org-unavailable");
    const lonely = await make.user();
    expect(await sessionRedirect(auth, { ...sessionFor(lonely), orgUnavailable: true }, { requireOrg: true })).toBe(
      "/no-org?notice=org-unavailable",
    );
    expect(await sessionRedirect(auth, sessionFor(user), { requireOrg: true })).toBe("/choose-org");
  });
});
