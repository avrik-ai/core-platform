/**
 * Request resolution (feature 007, task T022, research R7): every outcome, against a real database. The page acts on
 * these outcomes; the layout only renders the shell they hold.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

import { accessContext } from "../../../src/server/authz/access.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, createTestConsole, resolveAs, signedIn, type TestConsole, worlds } from "./helpers.ts";

describe("resolveFor", () => {
  const database = migratedDatabase();
  const { make, assign } = worlds(database);
  let setup: TestConsole;

  beforeAll(async () => {
    setup = createTestConsole(database());
    await setup.cp.authz.syncBuiltIns();
  });

  /** An org with Apps sales (notes on) and marketing (notes off), and a signed-in member. */
  async function world() {
    const org = await make.org({ slug: `org-${Math.random().toString(36).slice(2, 9)}` });
    const sales = await make.app(org.id, { name: "Sales", slug: "sales", enabled_modules: JSON.stringify(["notes"]) });
    const marketing = await make.app(org.id, {
      name: "Marketing",
      slug: "marketing",
      enabled_modules: JSON.stringify([]),
    });
    const member = await signedIn(setup, [org.id]);
    return { org, sales, marketing, member, slug: String(org.slug) };
  }

  it("serves identity paths without a session", async () => {
    expect(await resolveAs(setup, null, "/sign-in")).toEqual({ outcome: "identity", screen: "sign-in", params: {} });
    expect(await resolveAs(setup, null, "/invite/abc")).toMatchObject({
      outcome: "identity",
      params: { token: "abc" },
    });
  });

  it("sends a console address without a session to sign-in, keeping where it was going", async () => {
    expect(await resolveAs(setup, null, "/demo/sales/notes?x=1")).toEqual({
      outcome: "redirect",
      to: `/sign-in?callbackURL=${encodeURIComponent("/demo/sales/notes?x=1")}`,
    });
  });

  it("sends the root to the current org", async () => {
    const { member, slug } = await world();
    expect(await resolveAs(setup, member.person, "/")).toEqual({ outcome: "redirect", to: `/${slug}` });
  });

  it("is not found for an org the person isn't an active member of, or that's removed", async () => {
    const { member } = await world();
    const other = await make.org();
    expect(await resolveAs(setup, member.person, `/${other.slug}/settings/profile`)).toEqual({
      outcome: "not-found",
      shell: null,
    });
    const removed = await make.org();
    await make.orgMember(removed.id, member.userId, { status: "active" });
    await database().query("update core_platform.orgs set removed_at = now() where id = $1", [removed.id]);
    expect((await resolveAs(setup, member.person, `/${removed.slug}`)).outcome).toBe("not-found");
  });

  it("renders the org the address names, another of the person's orgs, with no switch step (feature 013)", async () => {
    const { org, member } = await world();
    const second = await make.org({ name: "Second" });
    await make.orgMember(second.id, member.userId, { status: "active" });
    const result = await resolveAs(setup, member.person, `/${second.slug}/settings/profile`);
    expect(result).toMatchObject({ outcome: "allowed", shell: { org: { id: second.id, base: `/${second.slug}` } } });
    expect(org.id).not.toBe(second.id);
    // The session's last-used org is still the first one: rendering a page changes nothing (the shell records it).
    expect(await resolveAs(setup, member.person, "/")).toEqual({ outcome: "redirect", to: `/${org.slug}` });
  });

  it("is not found for an org the person isn't in, the same as one that doesn't exist", async () => {
    const { member } = await world();
    const elsewhere = await make.org({ name: "Elsewhere" });
    expect(await resolveAs(setup, member.person, `/${elsewhere.slug}/settings/profile`)).toMatchObject({
      outcome: "not-found",
    });
    expect(await resolveAs(setup, member.person, "/no-such-org/settings/profile")).toMatchObject({
      outcome: "not-found",
    });
  });

  it("is not found for an App the person can't reach, and a module the console doesn't have", async () => {
    const { org, sales, member, slug } = await world();
    expect((await resolveAs(setup, member.person, `/${slug}/sales/notes/items`)).outcome).toBe("not-found");
    await assign({ org: org.id, role: builtInRole("notes:viewer"), user: member.userId, app: sales.id });
    expect((await resolveAs(setup, member.person, `/${slug}/sales/tasks/items`)).outcome).toBe("not-found");
    expect((await resolveAs(setup, member.person, `/${slug}/elsewhere/notes/items`)).outcome).toBe("not-found");
  });

  it("sends someone whose last App became unreachable to the org, and is not found for any other App (FR-025)", async () => {
    const { org, sales, member, slug } = await world();
    await database().query("update core_platform.org_members set last_app_id = $1 where org_id = $2 and user_id = $3", [
      sales.id,
      org.id,
      member.userId,
    ]);
    expect(await resolveAs(setup, member.person, `/${slug}/sales/notes/items`)).toMatchObject({
      outcome: "redirect",
      to: `/${slug}?notice=app-unavailable`,
    });
    expect((await resolveAs(setup, member.person, `/${slug}/marketing/notes/items`)).outcome).toBe("not-found");
    expect((await resolveAs(setup, member.person, `/${slug}/elsewhere`)).outcome).toBe("not-found");
  });

  it("allows a page the person's roles allow, and is not found for one they don't", async () => {
    const { org, sales, member, slug } = await world();
    await assign({ org: org.id, role: builtInRole("notes:viewer"), user: member.userId, app: sales.id });
    const allowed = await resolveAs(setup, member.person, `/${slug}/sales/notes/items/7`);
    expect(allowed).toMatchObject({
      outcome: "allowed",
      route: { kind: "module-page", params: { id: "7" } },
      shell: { org: { id: org.id }, app: { id: sales.id }, inApp: true },
    });
    const denied = await resolveAs(setup, member.person, `/${slug}/sales/notes/items/new`);
    expect(denied.outcome).toBe("not-found");
    expect(denied).toMatchObject({ shell: { app: { id: sales.id } } });
  });

  it("is not found for a module that's off in the App", async () => {
    const { org, marketing, member, slug } = await world();
    await assign({ org: org.id, role: builtInRole("notes:viewer"), user: member.userId, app: marketing.id });
    expect((await resolveAs(setup, member.person, `/${slug}/marketing/notes/items`)).outcome).toBe("not-found");
  });

  it("filters the menus: the Org Owner sees every module and provided Admin item, a Viewer only reading items", async () => {
    const { org, sales, member, slug } = await world();
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: member.userId });
    await assign({ org: org.id, role: builtInRole("notes:owner"), user: member.userId });
    const owner = await resolveAs(setup, member.person, `/${slug}/sales/home`);
    if (owner.outcome !== "allowed") throw new Error(owner.outcome);
    expect(owner.shell.modules.map((module) => [module.id, module.items.map((item) => item.label)])).toEqual([
      ["notes", ["Items"]],
    ]);
    expect(owner.shell.admin.map((group) => group.group)).toEqual([
      "General Settings",
      "Organization",
      "Security",
      "Notes",
    ]);
    expect(owner.shell.admin.flatMap((group) => group.items.map((item) => item.href))).toContain(
      `/${slug}/admin/org/users`,
    );
    expect(owner.shell.settings).toHaveLength(6);
    expect(owner.shell.homeTabs?.map((tab) => tab.label)).toEqual(["Overview", "Notes"]);

    const viewer = await signedIn(setup, [org.id]);
    await assign({ org: org.id, role: builtInRole("notes:viewer"), user: viewer.userId, app: sales.id });
    const seen = await resolveAs(setup, viewer.person, `/${slug}/sales/home`);
    if (seen.outcome !== "allowed") throw new Error(seen.outcome);
    expect(seen.shell.modules[0]?.items.map((item) => item.label)).toEqual(["Items"]);
    expect(seen.shell.admin).toEqual([]);
    expect(seen.shell.settings).toHaveLength(6);
  });

  it("records the menus as one batch decision, and decides each once per request", async () => {
    const { org, sales, member, slug } = await world();
    await assign({ org: org.id, role: builtInRole("notes:viewer"), user: member.userId, app: sales.id });
    const result = await resolveAs(setup, member.person, `/${slug}/sales/notes/items`);
    if (result.outcome !== "allowed") throw new Error(result.outcome);
    const batch = vi.spyOn(accessContext(result.access), "batch");
    expect(batch).not.toHaveBeenCalled();
    const [records] = await database().query<{ n: string }>(
      "select count(*) as n from core_platform.audit_log where org_id = $1 and kind = 'authorization' and action = 'batch'",
      [org.id],
    );
    expect(Number(records?.n)).toBe(1);
  });

  it("redirects the App's root to its home, and to a remembered dashboard tab that's still allowed", async () => {
    const { org, sales, member, slug } = await world();
    await assign({ org: org.id, role: builtInRole("notes:viewer"), user: member.userId, app: sales.id });
    expect(await resolveAs(setup, member.person, `/${slug}/sales`)).toEqual({
      outcome: "redirect",
      to: `/${slug}/sales/home`,
    });
    const cookie = encodeURIComponent(JSON.stringify({ [String(sales.id)]: "notes" }));
    expect(await resolveAs(setup, member.person, `/${slug}/sales`, cookie)).toEqual({
      outcome: "redirect",
      to: `/${slug}/sales/home/notes`,
    });
  });

  it("allows the person's own Settings pages without any role", async () => {
    const { member, slug } = await world();
    expect(await resolveAs(setup, member.person, `/${slug}/settings/profile`)).toMatchObject({
      outcome: "allowed",
      route: { kind: "settings" },
    });
  });

  it("shows 'no access yet' at the org's home for a member with no roles", async () => {
    const { member, slug } = await world();
    expect((await resolveAs(setup, member.person, `/${slug}`)).outcome).toBe("no-access");
  });
});
