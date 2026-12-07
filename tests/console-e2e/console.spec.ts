/**
 * User Story 1 (feature 007, task T027, quickstart scenarios 1 and 2): a product's brand, landing page and modules
 * become a complete console.
 */
import { BASE_URL, demoOrgId, expect, ROUTES, signInAs, signInFast, sql, test } from "./support";

const ADMIN_MENU = ROUTES.admin;
const SETTINGS_MENU = ROUTES.settings;

test.describe("a console from a brand, a landing page and modules @notes", () => {
  test("signs the admin in to the App they last used, in the console's brand", async ({ page }) => {
    // Other specs open other orgs as the admin, and the console lands people in the org they used last (feature 013),
    // so this records Demo as the last used, as opening a Demo page from a link does.
    await signInFast(page, "owner");
    const demo = await demoOrgId();
    const recorded = await page.request.post("/api/auth/core-platform/switch-org", {
      data: { orgId: demo },
      headers: { origin: BASE_URL },
    });
    expect(recorded.status(), await recorded.text()).toBe(200);
    await page.context().clearCookies();
    await page.goto("/sign-in");
    await expect(page.getByRole("img", { name: "Example Console" }).first()).toBeVisible();
    await signInAs(page, "owner");
    await expect(page).toHaveURL(/\/demo\/sales\/home$/);
    const sidebar = page.getByRole("navigation", { name: "Console" }).or(page.locator("[data-sidebar=sidebar]"));
    await expect(sidebar.getByRole("img", { name: "Example Console" }).first()).toBeVisible();
    await expect(page).toHaveTitle("Overview · Sales · Example Console");
  });

  test("exports a note, recording the event in the audit log (feature 011)", async ({ page }) => {
    await signInFast(page, "owner");
    await page.goto("/demo/sales/notes/notes");
    await page.getByRole("link", { name: "sales note 1" }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export" }).click();
    expect((await download).suggestedFilename()).toBe("sales note 1.txt");
    const [event] = await sql<{ module: string; action: string; actor_label: string; source: string }>(
      `select module, action, actor_label, source from core_platform.audit_log
       where kind = 'module_event' and action = 'notes:note:export' order by at desc limit 1`,
    );
    expect(event).toMatchObject({ module: "notes", action: "notes:note:export", source: "console" });

    await page.goto("/demo/admin/security/audit?kind=module_event");
    await expect(page.getByRole("row", { name: /Note exported/ }).first()).toBeVisible();
  });

  test("opens each Notes page, the dashboard tab, the settings tab and the Admin item", async ({ page }) => {
    await signInFast(page, "owner");
    await page.goto("/demo/sales/home");
    await page.getByRole("link", { name: "Notes", exact: true }).first().click();
    await expect(page).toHaveURL(/\/demo\/sales\/notes\/notes$/);
    await expect(page.getByRole("heading", { name: "Notes" }).or(page.getByText("Notes in this App"))).toBeVisible();

    await page.getByRole("link", { name: "sales note 1" }).click();
    await expect(page).toHaveURL(/\/demo\/sales\/notes\/notes\/[0-9a-f-]{36}$/);
    await expect(page).toHaveTitle("sales note 1 · Sales · Example Console");

    await page.getByRole("link", { name: "Notebooks" }).click();
    await expect(page.getByText("The notebooks in this App.")).toBeVisible();

    await page.goto("/demo/sales/home/notes");
    await expect(page.getByText("Notes you can read")).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "App home" }).getByRole("link", { name: "Notes" }),
    ).toHaveAttribute("aria-current", "page");

    await page.goto("/demo/sales/settings/notes");
    await expect(page.getByTestId("notes-settings-tab")).toBeVisible();

    await page.goto("/demo/admin/m/notes/retention");
    await expect(page.getByText("How long Demo keeps notes.")).toBeVisible();
  });

  test("remembers the home tab per App, and falls back when it's no longer allowed (FR-027a)", async ({ page }) => {
    await signInFast(page, "owner");
    await page.goto("/demo/marketing/home/notes");
    await expect(page.getByText("Notes you can read")).toBeVisible();
    // The tab is remembered in the browser, after hydration (home-tabs.tsx).
    await expect
      .poll(async () => (await page.context().cookies()).find((cookie) => cookie.name === "cp_home")?.value ?? "")
      .toContain("notes");
    await page.goto("/demo/marketing");
    await expect(page).toHaveURL(/\/demo\/marketing\/home\/notes$/);
    const [marketing] = await sql<{ id: string; enabled_modules: string[] }>(
      "select id, enabled_modules from core_platform.apps where slug = 'marketing'",
    );
    try {
      await sql("update core_platform.apps set enabled_modules = '[]' where id = $1", [marketing?.id]);
      await page.goto("/demo/marketing");
      await expect(page).toHaveURL(/\/demo\/marketing\/home$/);
    } finally {
      await sql("update core_platform.apps set enabled_modules = $2 where id = $1", [
        marketing?.id,
        JSON.stringify(marketing?.enabled_modules ?? []),
      ]);
    }
  });

  test("lists Notes' built-in roles in Admin › Roles", async ({ page }) => {
    await signInFast(page, "owner");
    await page.goto("/demo/admin/security/roles");
    for (const role of ["Notes Owner", "Notes Admin", "Notes Editor", "Notes Viewer"]) {
      await expect(page.getByText(role, { exact: true }).first()).toBeVisible();
    }
  });

  test("opens every Settings item and every provided Admin item at its address", async ({ page }) => {
    await signInFast(page, "owner");
    for (const item of SETTINGS_MENU) {
      const response = await page.goto(`/demo/settings/${item.path}`);
      expect(response?.status(), item.path).toBe(200);
      await expect(page.getByRole("navigation", { name: "breadcrumb" })).toContainText(item.label);
    }
    // The standalone console isn't given cloud accounts, or single sign-on and SCIM, so it doesn't serve their items.
    const served = (entry: (typeof ADMIN_MENU)[number]) =>
      entry.provided && !(process.env.CONSOLE === "standalone" && entry.requires);
    for (const item of ADMIN_MENU.filter(served)) {
      const response = await page.goto(`/demo/admin/${item.path}`);
      expect(response?.status(), item.path).toBe(200);
      await expect(page.getByRole("navigation", { name: "breadcrumb" })).toContainText(item.label);
    }
    for (const item of ADMIN_MENU.filter((entry) => !served(entry))) {
      const response = await page.goto(`/demo/admin/${item.path}`);
      expect(response?.status(), item.path).toBe(404);
    }
  });
});
