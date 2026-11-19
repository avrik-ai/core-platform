/**
 * Joining a single-org installation by signing up (feature 013, tasks T013 and T019, FR-006, research R8): someone
 * who signed up and was never a member joins the one org with no roles the first time they open the console, audited,
 * and sees "no access yet". Nobody joins this way when self sign-up is off, and removed members don't rejoin.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { factories, type Row } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { createTestConsole, resolveAs, signedIn, type TestConsole } from "./helpers.ts";

describe("joining a single-org installation by signing up", () => {
  const database = migratedDatabase();
  const make = factories(database);
  let setup: TestConsole;
  let org: Row;

  beforeAll(async () => {
    setup = createTestConsole(database(), undefined, { orgMode: "single" });
    await setup.cp.authz.syncBuiltIns();
    org = await make.org({ slug: "solo" });
  });

  const membership = async (userId: string) =>
    (
      await database().query<{ status: string }>(
        "select status from core_platform.org_members where org_id = $1 and user_id = $2",
        [org.id, userId],
      )
    )[0];

  it("joins the one org with no roles, audited, and shows no access yet", async () => {
    const { person, userId } = await signedIn(setup, []);
    const resolution = await resolveAs(setup, person, "/");
    expect(resolution.outcome).toBe("no-access");
    expect(await membership(userId)).toEqual({ status: "active" });
    expect(await database().query("select 1 from core_platform.role_assignments where user_id = $1", [userId])).toEqual(
      [],
    );
    const [audit] = await database().query<{ details: { via: string } }>(
      "select details from core_platform.audit_log where action = 'platform:signin:member-joined' and resource_id = $1",
      [userId],
    );
    expect(audit?.details.via).toBe("self-sign-up");
    // A second visit adds nothing.
    await resolveAs(setup, person, "/");
    expect(
      await database().query(
        "select 1 from core_platform.audit_log where action = 'platform:signin:member-joined' and resource_id = $1",
        [userId],
      ),
    ).toHaveLength(1);
  });

  it("doesn't let a removed or suspended member back in", async () => {
    // Removing deletes the membership and audits it, as the directory does.
    const removed = await signedIn(setup, [org.id]);
    await database().query("delete from core_platform.org_members where org_id = $1 and user_id = $2", [
      org.id,
      removed.userId,
    ]);
    await database().query(
      `insert into core_platform.audit_log (id, org_id, kind, actor_type, action, resource_type, resource_id, source)
       values (gen_random_uuid(), $1, 'admin_change', 'system', 'platform:member:removed', 'platform::User', $2, 'test')`,
      [org.id, removed.userId],
    );
    expect(await resolveAs(setup, removed.person, "/")).toMatchObject({ outcome: "redirect", to: "/no-org" });
    expect(await membership(removed.userId)).toBeUndefined();

    const suspended = await signedIn(setup, [org.id]);
    await database().query(
      "update core_platform.org_members set status = 'suspended' where org_id = $1 and user_id = $2",
      [org.id, suspended.userId],
    );
    expect(await resolveAs(setup, suspended.person, "/")).toMatchObject({ outcome: "redirect", to: "/no-org" });
    expect(await membership(suspended.userId)).toEqual({ status: "suspended" });
  });

  it("joins nobody when self sign-up is off", async () => {
    const { person, userId } = await signedIn(setup, []);
    const closed = createTestConsole(database(), undefined, { orgMode: "single", selfSignUp: false });
    expect(await resolveAs(closed, person, "/")).toMatchObject({ outcome: "redirect", to: "/no-org" });
    expect(await membership(userId)).toBeUndefined();
  });

  it("joins nobody in a multi-org installation", async () => {
    const { person, userId } = await signedIn(setup, []);
    const multi = createTestConsole(database(), undefined, { orgMode: "multi" });
    await resolveAs(multi, person, "/");
    expect(await membership(userId)).toBeUndefined();
  });
});
