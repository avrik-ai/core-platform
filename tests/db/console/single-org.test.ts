/**
 * A single-org installation (feature 013, tasks T012 and T021, FR-004 to FR-009): its addresses leave out the org, an
 * address that still names it redirects, nobody can create another org, and an App can't take a top-level address.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { factories, type Row } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, createTestConsole, resolveAs, signedIn, type TestConsole } from "./helpers.ts";

const API = "/api/core-platform/v1";

describe("a single-org installation", () => {
  const database = migratedDatabase();
  const make = factories(database);
  let setup: TestConsole;
  let org: Row;
  let owner: Awaited<ReturnType<typeof signedIn>>;

  beforeAll(async () => {
    setup = createTestConsole(database(), undefined, { orgMode: "single" });
    await setup.cp.authz.syncBuiltIns();
    org = await make.org({ slug: "acme" });
    owner = await signedIn(setup, [org.id]);
    await make.roleAssignment({
      org_id: org.id,
      role_id: builtInRole("platform:org-owner"),
      principal_type: "user",
      user_id: owner.userId,
    });
  });

  it("serves the org's pages without the org in the address", async () => {
    const admin = await resolveAs(setup, owner.person, "/admin/general");
    expect(admin).toMatchObject({ outcome: "allowed", shell: { orgMode: "single", org: { id: org.id, base: "" } } });
    if (admin.outcome !== "allowed") return;
    expect(admin.shell.crumbs[0]?.label).not.toBe(org.name);
    for (const link of [...admin.shell.settings, ...admin.shell.admin.flatMap((group) => group.items)]) {
      expect(link.href.startsWith("/acme")).toBe(false);
    }
  });

  it("redirects an address that names the org to the same page without it", async () => {
    expect(await resolveAs(setup, owner.person, "/acme/admin/general?x=1")).toEqual({
      outcome: "redirect",
      to: "/admin/general?x=1",
    });
    expect(await resolveAs(setup, null, "/acme")).toEqual({ outcome: "redirect", to: "/" });
  });

  it("serves no org creation, chooser or deletion page", async () => {
    for (const path of ["/orgs/new", "/deletion", `/orgs/${org.id}/deletion`]) {
      expect((await resolveAs(setup, owner.person, path)).outcome).toBe("not-found");
    }
  });

  it("refuses creating an org through the API, even when creation is allowed", async () => {
    const allowing = createTestConsole(database(), undefined, { orgMode: "single", allowOrgCreation: true });
    const someone = await signedIn(allowing, [org.id]);
    const response = await someone.person.post(`${API}/orgs`, { name: "Second", slug: "second" });
    expect(response.status).toBe(404);
    expect(await database().query("select 1 from core_platform.orgs where slug = 'second'")).toEqual([]);
  });

  it.each(["sign-in", "invite", "api", "_next", "orgs", "admin", "settings", "acme"])(
    "refuses the App address %s",
    async (slug) => {
      const response = await owner.person.post(`${API}/apps`, { name: "An App", slug });
      expect(response.status).toBe(422);
    },
  );

  it("accepts an ordinary App address, served at the top level", async () => {
    const response = await owner.person.post(`${API}/apps`, { name: "Sales", slug: "sales" });
    expect(response.status).toBe(201);
    expect(await resolveAs(setup, owner.person, "/sales/home")).toMatchObject({ outcome: "allowed" });
  });

  it("refuses deleting its org from the console, and says it's single-org", async () => {
    const response = await owner.person.post(`${API}/org/deletion`, { confirmName: String(org.name) });
    expect(response.status).toBe(404);
    expect(
      await database().query("select 1 from core_platform.orgs where id = $1 and removed_at is null", [org.id]),
    ).toHaveLength(1);
    const view = (await (await owner.person.get(`${API}/me/organization`)).json()) as {
      installation: { orgMode: string };
    };
    expect(view.installation).toEqual({ orgMode: "single" });
  });
});
