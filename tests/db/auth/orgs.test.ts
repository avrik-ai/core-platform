/** US3: several orgs, the current org, and access ending on the next request (FR-007, FR-011 to FR-013, SC-003, SC-006). */
import { describe, expect, it } from "vitest";

import { resolveSessionIdentity, sessionRedirect } from "../../../src/server/auth/identity.ts";
import { factories, type Row } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { browser, createTestAuth, type TestAuth } from "./helpers.ts";

const PASSWORD = "correct horse battery staple";

describe("orgs", () => {
  const database = migratedDatabase();
  const make = factories(database);

  /** A verified person who is an active member of each given org, signed in. */
  async function member(setup: TestAuth, email: string, orgIds: unknown[]) {
    const person = browser(setup.auth);
    await person.post("/sign-up/email", { email, password: PASSWORD });
    const [user] = await database().query<{ id: string }>("select id from core_platform.users where email = $1", [
      email,
    ]);
    for (const orgId of orgIds) await make.orgMember(orgId, user?.id);
    await person.get(setup.mail.lastTo(email)?.links[0] ?? "");
    return { person, userId: String(user?.id) };
  }
  const identity = (setup: TestAuth, person: ReturnType<typeof browser>) =>
    resolveSessionIdentity(setup.auth, person.headers());

  it("lists the person's orgs, and switches in under 1 second without signing in again (SC-006)", async () => {
    const setup = createTestAuth(database());
    const [first, second] = [await make.org({ name: "First" }), await make.org({ name: "Second" })];
    const { person } = await member(setup, "switch@example.com", [first.id, second.id]);
    const listed = (await (await person.get("/core-platform/orgs")).json()) as {
      orgs: { id: string; current: boolean }[];
    };
    expect(listed.orgs.map((org) => org.id).sort()).toEqual([first.id, second.id].sort());

    const started = performance.now();
    const response = await person.post("/core-platform/switch-org", { orgId: second.id });
    expect(response.status).toBe(200);
    expect((await identity(setup, person))?.orgId).toBe(second.id);
    expect(performance.now() - started).toBeLessThan(1000);

    await person.post("/core-platform/switch-org", { orgId: first.id });
    expect((await identity(setup, person))?.orgId).toBe(first.id);
  });

  it("writes one org-switched record for a switch, and none for a refused one", async () => {
    const setup = createTestAuth(database());
    const [first, second, outside] = [await make.org(), await make.org(), await make.org()];
    const { person } = await member(setup, "audit-switch@example.com", [first.id, second.id]);
    await person.post("/core-platform/switch-org", { orgId: second.id });
    await person.post("/core-platform/switch-org", { orgId: outside.id });
    const rows = await database().query<{ org_id: string }>(
      "select org_id from core_platform.audit_log where action = 'platform:auth:org-switched' and org_id = any($1)",
      [[first.id, second.id, outside.id]],
    );
    expect(rows).toEqual([{ org_id: second.id }]);
  });

  it("answers a non-member org and a missing org with the same 404 (FR-012)", async () => {
    const setup = createTestAuth(database());
    const [mine, theirs] = [await make.org(), await make.org()];
    const { person } = await member(setup, "outsider@example.com", [mine.id]);
    const notMine = await person.post("/core-platform/switch-org", { orgId: theirs.id });
    const missing = await person.post("/core-platform/switch-org", { orgId: crypto.randomUUID() });
    const garbage = await person.post("/core-platform/switch-org", { orgId: "not-a-uuid" });
    expect([notMine.status, missing.status, garbage.status]).toEqual([404, 404, 404]);
    const bodies = [await notMine.json(), await missing.json(), await garbage.json()];
    expect(bodies[0]).toEqual(bodies[1]);
    expect(bodies[1]).toEqual(bodies[2]);
    expect((await identity(setup, person))?.orgId).toBe(mine.id);
  });

  it("lands people in the org they used last, even after signing out", async () => {
    const setup = createTestAuth(database());
    const [first, second] = [await make.org(), await make.org()];
    const { person } = await member(setup, "last@example.com", [first.id, second.id]);
    await person.post("/core-platform/switch-org", { orgId: second.id });
    await person.post("/sign-out");
    const again = browser(setup.auth);
    await again.post("/sign-in/email", { email: "last@example.com", password: PASSWORD });
    expect((await identity(setup, again))?.orgId).toBe(second.id);
  });

  it("asks a person with several orgs to choose the first time, and picks the only org for a person with one", async () => {
    const setup = createTestAuth(database());
    const [first, second] = [await make.org(), await make.org()];
    const several = await member(setup, "several@example.com", [first.id, second.id]);
    const found = await identity(setup, several.person);
    expect(found?.orgId).toBeNull();
    expect(await sessionRedirect(setup.auth, found, { requireOrg: true })).toBe("/choose-org");
    expect(await sessionRedirect(setup.auth, found, { requireOrg: true, returnTo: "/apps" })).toBe(
      "/choose-org?callbackURL=%2Fapps",
    );

    const only = await member(setup, "only@example.com", [first.id]);
    expect((await identity(setup, only.person))?.orgId).toBe(first.id);
  });

  it("sends a person with no org to the no-org screen (FR-013)", async () => {
    const setup = createTestAuth(database());
    const { person } = await member(setup, "lonely@example.com", []);
    const found = await identity(setup, person);
    expect(await sessionRedirect(setup.auth, found, { requireOrg: true })).toBe("/no-org");
    expect(await sessionRedirect(setup.auth, null, { returnTo: "/apps/1?tab=a" })).toBe(
      "/sign-in?callbackURL=%2Fapps%2F1%3Ftab%3Da",
    );
    expect(await sessionRedirect(setup.auth, null, { returnTo: "//evil.example" })).toBe("/sign-in");
  });

  describe("removal cuts access on the next request (SC-003, FR-007)", () => {
    async function inOrg(setup: TestAuth, email: string) {
      const org: Row = await make.org();
      const signedIn = await member(setup, email, [org.id]);
      expect((await identity(setup, signedIn.person))?.orgId).toBe(org.id);
      return { org, ...signedIn };
    }

    it("when the membership is deleted", async () => {
      const setup = createTestAuth(database());
      const { org, person, userId } = await inOrg(setup, "gone@example.com");
      await database().query("delete from core_platform.org_members where org_id = $1 and user_id = $2", [
        org.id,
        userId,
      ]);
      expect((await identity(setup, person))?.orgId).toBeNull();
      expect((await person.post("/core-platform/switch-org", { orgId: org.id })).status).toBe(404);
    });

    it("when the membership is suspended", async () => {
      const setup = createTestAuth(database());
      const { org, person, userId } = await inOrg(setup, "paused@example.com");
      await database().query(
        "update core_platform.org_members set status = 'suspended' where org_id = $1 and user_id = $2",
        [org.id, userId],
      );
      expect((await identity(setup, person))?.orgId).toBeNull();
    });

    it("when the org is removed", async () => {
      const setup = createTestAuth(database());
      const { org, person } = await inOrg(setup, "orgless@example.com");
      await database().query("update core_platform.orgs set removed_at = now() where id = $1", [org.id]);
      expect((await identity(setup, person))?.orgId).toBeNull();
    });

    it("when the person is suspended or removed", async () => {
      const setup = createTestAuth(database());
      const suspended = await inOrg(setup, "suspended@example.com");
      await database().query("update core_platform.users set status = 'suspended' where id = $1", [suspended.userId]);
      expect(await identity(setup, suspended.person)).toBeNull();

      const removed = await inOrg(setup, "removed-person@example.com");
      await database().query("update core_platform.users set removed_at = now() where id = $1", [removed.userId]);
      expect(await identity(setup, removed.person)).toBeNull();
    });
  });
});
