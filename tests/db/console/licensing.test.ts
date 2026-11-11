/**
 * The console's module states and unavailable screens for each license stage (feature 009, task T023,
 * data-model.md "Module state", research R13), and FR-017a's menu visibility.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { defineModule } from "../../../src/platform/module/define-module.ts";
import { directoryInternalsOf } from "../../../src/server/directory/internals.ts";
import { entitledModules } from "../../../src/server/directory/modules.ts";
import { appFor, fakeModule } from "../../unit/console/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, createTestConsole, resolveAs, signedIn, type TestConsole, worlds } from "./helpers.ts";

const DAY = 86_400_000;
const days = (n: number) => new Date(Date.now() + n * DAY);

describe("license stages in the console", () => {
  const database = migratedDatabase();
  const { make, assign } = worlds(database);
  let setup: TestConsole;

  beforeAll(async () => {
    const settings = { label: "Reports", schema: z.object({ days: z.number().optional() }), defaults: {} };
    setup = createTestConsole(database(), [
      defineModule(fakeModule("notes")),
      defineModule(
        fakeModule("reports", {
          app: appFor("reports", { license: { required: true }, settings }),
          nav: [{ label: "Reports", page: "items", action: "reports:item:read" }],
        }),
      ),
    ]);
    await setup.cp.authz.syncBuiltIns();
  });

  /** An org with Sales and Marketing, both with Reports on, and an Org Owner who also holds Reports' Owner role. */
  async function world(grant?: Record<string, unknown>) {
    const org = await make.org({ slug: `lic-${Math.random().toString(36).slice(2, 9)}` });
    const sales = await make.app(org.id, { name: "Sales", slug: "sales", enabled_modules: ["notes", "reports"] });
    const marketing = await make.app(org.id, {
      name: "Marketing",
      slug: "marketing",
      enabled_modules: ["notes", "reports"],
    });
    await database().query(
      "update core_platform.apps set modules_enabled_at = jsonb_build_object('reports', '2020-01-01T00:00:00.000Z') where id = $1",
      [sales.id],
    );
    if (grant) await make.entitlement(org.id, { module_id: "reports", ...grant });
    const member = await signedIn(setup, [org.id]);
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: member.userId });
    await assign({ org: org.id, role: builtInRole("reports:owner"), user: member.userId });
    return { org, sales, marketing, member, slug: String(org.slug) };
  }

  const state = async (setupWorld: Awaited<ReturnType<typeof world>>, app = "sales") => {
    const result = await resolveAs(setup, setupWorld.member.person, `/${setupWorld.slug}/${app}/home`);
    if (result.outcome !== "allowed") throw new Error(result.outcome);
    return result.shell;
  };
  const outcome = async (w: Awaited<ReturnType<typeof world>>, path: string) => {
    const result = await resolveAs(setup, w.member.person, `/${w.slug}/${path}`);
    return result.outcome === "unavailable" ? `unavailable:${result.variant}` : result.outcome;
  };
  const entitled = async (orgId: unknown) =>
    (
      await entitledModules(
        directoryInternalsOf(setup.cp.directory).db,
        directoryInternalsOf(setup.cp.directory),
        String(orgId),
      )
    ).has("reports");

  it("not licensed: the upgrade screen everywhere, hidden from the menus, and not entitled", async () => {
    const w = await world();
    const shell = await state(w);
    expect(shell.moduleStates.reports).toBe("not-licensed");
    expect(shell.modules.map((module) => module.id)).toEqual(["notes"]);
    expect(shell.homeTabs?.map((tab) => tab.module)).not.toContain("reports");
    expect(shell.admin.map((group) => group.group)).not.toContain("Reports");
    expect(await outcome(w, "sales/reports/items")).toBe("unavailable:upgrade");
    expect(await outcome(w, "sales/home/reports")).toBe("unavailable:upgrade");
    expect(await outcome(w, "admin/m/reports/retention")).toBe("unavailable:upgrade");
    expect(await outcome(w, "sales/settings/reports")).toBe("unavailable:upgrade");
    expect(await entitled(w.org.id)).toBe(false);
  });

  it("expiring and grace: on, and entitled", async () => {
    for (const ends of [days(10), days(-5)]) {
      const w = await world({ expires_at: ends });
      expect((await state(w)).moduleStates.reports).toBe("on");
      expect(await outcome(w, "sales/reports/items")).toBe("allowed");
      expect(await entitled(w.org.id)).toBe(true);
    }
  });

  it("read-only: pages open, the settings tab opens, and it stays in the menus", async () => {
    const w = await world({ expires_at: days(-20) });
    const shell = await state(w);
    expect(shell.moduleStates.reports).toBe("read-only");
    expect(shell.modules.map((module) => module.id)).toContain("reports");
    expect(await outcome(w, "sales/reports/items")).toBe("allowed");
    expect(await outcome(w, "sales/settings/reports")).toBe("allowed");
    expect(await outcome(w, "sales/reports/items/new")).toBe("not-found");
    expect(await entitled(w.org.id)).toBe(true);
  });

  it("locked: the renewal screen, still in the menus, with its end date, and not entitled", async () => {
    const w = await world({ expires_at: days(-50) });
    const shell = await state(w);
    expect(shell.moduleStates.reports).toBe("locked");
    expect(shell.modules.find((module) => module.id === "reports")?.items.map((item) => item.label)).toEqual([
      "Reports",
    ]);
    expect(shell.homeTabs?.map((tab) => tab.module)).toContain("reports");
    expect(shell.admin.map((group) => group.group)).toContain("Reports");
    expect(shell.licenseTerms.reports?.endsAt).toBeTruthy();
    expect(await outcome(w, "sales/reports/items")).toBe("unavailable:renew");
    expect(await outcome(w, "admin/m/reports/retention")).toBe("unavailable:renew");
    expect(await entitled(w.org.id)).toBe(false);
  });

  it("no seat: the no-seat screen until the person has a seat", async () => {
    const w = await world({ limits: { seats: 1 } });
    expect((await state(w)).moduleStates.reports).toBe("no-seat");
    expect(await outcome(w, "sales/reports/items")).toBe("unavailable:no-seat");
    await make.insert("module_seats", { org_id: w.org.id, module_id: "reports", user_id: w.member.userId });
    expect((await state(w)).moduleStates.reports).toBe("on");
  });

  it("over the App limit: the later App shows the over-limit screen, the earlier one works", async () => {
    const w = await world({ limits: { apps: 1 } });
    expect((await state(w, "sales")).moduleStates.reports).toBe("on");
    expect((await state(w, "marketing")).moduleStates.reports).toBe("over-limit");
    expect(await outcome(w, "marketing/reports/items")).toBe("unavailable:over-limit");
    expect(await outcome(w, "sales/reports/items")).toBe("allowed");
  });

  it("gives managers notices and the license link, and members neither", async () => {
    const w = await world({ expires_at: days(10) });
    const shell = await state(w);
    expect(shell.canManageLicense).toBe(true);
    expect(shell.licenseNotices).toMatchObject([{ kind: "expiring", module: "reports" }]);
    const viewer = await signedIn(setup, [w.org.id]);
    await assign({ org: w.org.id, role: builtInRole("reports:viewer"), user: viewer.userId });
    const seen = await resolveAs(setup, viewer.person, `/${w.slug}/sales/home`);
    if (seen.outcome !== "allowed") throw new Error(seen.outcome);
    expect(seen.shell.canManageLicense).toBe(false);
    expect(seen.shell.licenseNotices).toEqual([]);
  });
});
