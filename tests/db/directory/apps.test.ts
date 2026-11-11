/**
 * Apps (005 task T024; FR-010 to FR-013): creating with entitled modules and the creator as App Admin, addresses,
 * updates and stale edits, the Members tab and its emails, people search, removal, and the batch-checked list.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import {
  createApp,
  getApp,
  listAppMembers,
  listApps,
  removeApp,
  searchPeopleForApp,
  updateApp,
} from "../../../src/server/directory/apps.ts";
import { migratedDatabase } from "../helpers.ts";
import {
  accessFor,
  auditActions,
  builtInRole,
  createTestDirectory,
  project,
  type TestDirectory,
  worlds,
} from "./helpers.ts";

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof CorePlatformAdminError) return error.code;
    throw error;
  }
};

describe("Apps", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestDirectory;

  beforeAll(async () => {
    setup = createTestDirectory(database());
    await setup.authz.syncBuiltIns();
  });

  async function setupOrg() {
    const { org, user, appA, appB } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: user.id });
    return { org, owner: accessFor(setup, user, org.id), ownerUser: user, appA, appB };
  }

  async function member(orgId: unknown, row: Record<string, unknown> = {}) {
    const user = await make.user(row);
    await make.orgMember(orgId, user.id);
    return user;
  }

  const slug = () => `app-${Math.random().toString(36).slice(2, 10)}`;

  it("creates an App with entitled modules and their defaults, and makes the creator App Admin", async () => {
    const { org } = await setupOrg();
    const creator = await member(org.id);
    await assign({ org: org.id, role: builtInRole("platform:org-admin"), user: creator.id });
    const access = accessFor(setup, creator, org.id);
    const app = await createApp(access, { name: "Research", slug: slug(), modules: ["demo"] });
    expect(app.modules).toEqual(["demo"]);
    const [row] = await database().query("select module_config from core_platform.apps where id = $1", [app.id]);
    expect(row?.module_config).toEqual({ demo: { defaultEnvironment: "sandbox", maxProjects: 50 } });
    const [admin] = await database().query(
      "select 1 from core_platform.role_assignments where user_id = $1 and app_id = $2 and role_id = $3",
      [creator.id, app.id, builtInRole("platform:app-admin")],
    );
    expect(admin).toBeDefined();
    expect(await auditActions(database, org.id)).toEqual(
      expect.arrayContaining(["platform:app:created", "platform:role:assigned"]),
    );
    const [assigned] = await database().query(
      "select actor_id from core_platform.audit_log where org_id = $1 and action = 'platform:role:assigned' and app_id = $2",
      [org.id, app.id],
    );
    expect(assigned?.actor_id).toBe(creator.id);
  });

  it("refuses unentitled modules, taken addresses and callers without platform:app:create", async () => {
    const { org, owner } = await setupOrg();
    expect(await code(createApp(owner, { name: "Paid", slug: slug(), modules: ["paid"] }))).toBe("invalid");
    await make.entitlement(org.id, { module_id: "paid" });
    expect(await code(createApp(owner, { name: "Paid", slug: slug(), modules: ["paid"] }))).toBe("ok");
    const address = slug();
    await createApp(owner, { name: "One", slug: address, modules: [] });
    expect(await code(createApp(owner, { name: "Two", slug: address, modules: [] }))).toBe("taken");
    const plain = accessFor(setup, await member(org.id), org.id);
    expect(await code(createApp(plain, { name: "Three", slug: slug(), modules: [] }))).toBe("not-found");
  });

  it("reuses the address of a removed App", async () => {
    const { owner } = await setupOrg();
    const address = slug();
    const app = await createApp(owner, { name: "Old", slug: address, modules: [] });
    await removeApp(owner, { id: app.id, confirmName: "Old", base: app.base });
    expect(await code(createApp(owner, { name: "New", slug: address, modules: [] }))).toBe("ok");
  });

  it("updates with a fresh base, refuses a stale one, and keeps App Admins to their App", async () => {
    const { org, owner, appA, appB } = await setupOrg();
    const current = await getApp(owner, { id: String(appA.id) });
    const renamed = await updateApp(owner, { id: current.id, name: "Sales EU", base: current.base });
    expect(renamed.name).toBe("Sales EU");
    expect(await code(updateApp(owner, { id: current.id, name: "Again", base: current.base }))).toBe("stale");
    const appAdmin = await member(org.id);
    await assign({ org: org.id, role: builtInRole("platform:app-admin"), user: appAdmin.id, app: appA.id });
    const scoped = accessFor(setup, appAdmin, org.id);
    const other = await getApp(owner, { id: String(appB.id) });
    expect(await code(updateApp(scoped, { id: other.id, name: "Mine", base: other.base }))).toBe("not-found");
    expect(await code(getApp(scoped, { id: String(appB.id) }))).toBe("not-found");
  });

  it("lists App and org-wide roles in the Members tab, with emails only for those who may see them", async () => {
    const { org, owner, appA } = await setupOrg();
    const viewer = await member(org.id, { name: "Viewer" });
    const team = await make.team(org.id, { name: "Analysts" });
    const robot = await make.serviceAccount(org.id, { name: "Robot" });
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: viewer.id, app: appA.id });
    await assign({ org: org.id, role: builtInRole("demo:editor"), team: team.id, app: appA.id });
    await assign({ org: org.id, role: builtInRole("demo:viewer"), serviceAccount: robot.id });
    const listed = await listAppMembers(owner, { id: String(appA.id) });
    const byName = new Map(listed.items.map((row) => [row.name, row]));
    expect(byName.get("Viewer")?.roles).toEqual([expect.objectContaining({ name: "Demo Viewer", scope: "app" })]);
    expect(byName.get("Viewer")?.email).toBe(viewer.email);
    expect(byName.get("Analysts")?.principal.type).toBe("team");
    expect(byName.get("Robot")?.roles).toEqual([expect.objectContaining({ scope: "org" })]);
    // Cloud Admin may read Apps, but not the directory or the App's members: names, no emails.
    const reader = await member(org.id);
    await assign({ org: org.id, role: builtInRole("platform:cloud-admin"), user: reader.id });
    const asReader = await listAppMembers(accessFor(setup, reader, org.id), { id: String(appA.id) });
    expect(asReader.items.length).toBeGreaterThan(0);
    expect(asReader.items.every((row) => row.email === undefined)).toBe(true);
    expect(await code(listAppMembers(accessFor(setup, viewer, org.id), { id: String(appA.id) }))).toBe("not-found");
  });

  it("searches active members only for people allowed to manage the App's members, at most 20", async () => {
    const { org, owner, appA } = await setupOrg();
    for (let i = 0; i < 25; i++) await member(org.id, { name: `Searchable ${i}` });
    await make.orgMember(org.id, (await make.user({ name: "Searchable suspended" })).id, { status: "suspended" });
    const found = await searchPeopleForApp(owner, { id: String(appA.id), q: "searchable" });
    expect(found).toHaveLength(20);
    expect(found.map((row) => row.name)).not.toContain("Searchable suspended");
    const plain = accessFor(setup, await member(org.id), org.id);
    expect(await code(searchPeopleForApp(plain, { id: String(appA.id), q: "searchable" }))).toBe("not-found");
  });

  it("removes an App after its name is confirmed, and its resources are not found next", async () => {
    const { org, owner } = await setupOrg();
    const app = await createApp(owner, { name: "Doomed", slug: slug(), modules: ["demo"] });
    const viewer = await member(org.id);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), user: viewer.id, app: app.id });
    const access = accessFor(setup, viewer, org.id);
    expect(await access.check("demo:project:read", project("p1", app.id))).toBe(true);
    expect(await code(removeApp(owner, { id: app.id, confirmName: "doomed", base: app.base }))).toBe("invalid");
    await removeApp(owner, { id: app.id, confirmName: "Doomed", base: app.base });
    expect(await access.check("demo:project:read", project("p1", app.id))).toBe(false);
    expect(await code(getApp(owner, { id: app.id }))).toBe("not-found");
  });

  it("lists only the Apps the caller may read", async () => {
    const { org, appA } = await setupOrg();
    const viewer = await member(org.id);
    await assign({ org: org.id, role: builtInRole("platform:app-admin"), user: viewer.id, app: appA.id });
    const listed = await listApps(accessFor(setup, viewer, org.id));
    expect(listed.items.map((app) => app.id)).toEqual([String(appA.id)]);
  });
});
