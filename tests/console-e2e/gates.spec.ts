/**
 * User Story 2 (feature 007, task T039, quickstart scenarios 4 to 8): the console shows only what the org is entitled
 * to, what the App has on, and what the person may use, and refuses the rest on the server.
 */
import type { Page } from "@playwright/test";

import { expect, signInFast, sql, test } from "./support";

const sidebar = (page: Page) => page.locator("[data-sidebar=sidebar]");

test.describe("the three gates", () => {
  test("a Notes Viewer sees only reading items, and Notes' create page is not found @notes", async ({ page }) => {
    await signInFast(page, "notesViewerInSales");
    await page.goto("/demo/sales/notes/notes");
    await expect(sidebar(page).getByRole("link", { name: "Notes", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "New note" })).toHaveCount(0);
    await expect(sidebar(page).getByText("Admin", { exact: true })).toHaveCount(0);
    expect((await page.goto("/demo/sales/notes/notes/new"))?.status()).toBe(404);
    expect((await page.goto("/demo/marketing/notes/notes"))?.status()).toBe(404);
  });

  test("an editor creates a note, which opens at its own address @notes", async ({ page }) => {
    await signInFast(page, "owner");
    await page.goto("/demo/sales/notes/notes/new");
    const title = `Created in the console ${Date.now()}`;
    await page.getByLabel("Title", { exact: true }).fill(title);
    await page.getByLabel("Note", { exact: true }).fill("Written by the end-to-end tests.");
    await page.getByRole("button", { name: "Save note" }).click();
    await page.waitForURL(/\/demo\/sales\/notes\/notes\/[0-9a-f-]{36}$/);
    await expect(page.getByText(title).first()).toBeVisible();
  });

  test("turning Notes off in an App hides it and makes its pages not found, on the next request @notes", async ({
    page,
  }) => {
    await signInFast(page, "owner");
    const [sales] = await sql<{ id: string; enabled_modules: string[] }>(
      "select a.id, a.enabled_modules from core_platform.apps a join core_platform.orgs o on o.id = a.org_id where o.slug = 'demo' and a.slug = 'sales'",
    );
    try {
      await sql("update core_platform.apps set enabled_modules = $2 where id = $1", [
        sales?.id,
        JSON.stringify((sales?.enabled_modules ?? []).filter((module) => module !== "notes")),
      ]);
      expect((await page.goto("/demo/sales/notes/notes"))?.status()).toBe(404);
      await page.goto("/demo/sales/home");
      await expect(sidebar(page).getByRole("link", { name: "Notes", exact: true })).toHaveCount(0);
      expect((await page.goto("/demo/sales/settings/notes"))?.status()).toBe(404);
    } finally {
      await sql("update core_platform.apps set enabled_modules = $2 where id = $1", [
        sales?.id,
        JSON.stringify(sales?.enabled_modules ?? []),
      ]);
    }
  });

  test("a paid module that's on but not entitled shows 'not included', and its actions are refused", async ({
    page,
  }) => {
    await signInFast(page, "owner");
    const response = await page.goto("/demo/sales/reports/reports");
    expect(response?.status()).toBe(200);
    await expect(page.getByTestId("module-not-included")).toContainText("Reports isn't included in your org's plan");
    await expect(sidebar(page).getByRole("link", { name: "Reports" })).toHaveCount(0);
    await page.goto("/demo/admin/m/reports/org");
    await expect(page.getByTestId("module-not-included")).toBeVisible();
    await page.goto("/demo/sales/home");
    await expect(sidebar(page).getByRole("button", { name: "Reports" })).toHaveCount(0);
  });

  // Feature 009: with no grace and no read-only period, the module locks at its end date and shows the renewal screen,
  // and its menu item stays, leading there (FR-017a).
  test("an entitlement that ends in a minute shows Reports, then the renewal screen without a restart", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await signInFast(page, "owner");
    const [demo] = await sql<{ id: string }>("select id from core_platform.orgs where slug = 'demo'");
    await sql(
      "insert into core_platform.entitlements (id, org_id, module_id, expires_at, grace_days, read_only_days) values (gen_random_uuid(), $1, 'reports', now() + interval '60 seconds', 0, 0)",
      [demo?.id],
    );
    try {
      await page.goto("/demo/sales/reports/reports");
      await expect(page.getByText("Usage reports for Sales.")).toBeVisible();
      await expect(sidebar(page).getByRole("link", { name: "Reports" })).toBeVisible();
      await expect
        .poll(
          async () => {
            await page.goto("/demo/sales/reports/reports");
            return page.locator('[data-testid="module-not-included"][data-variant="renew"]').count();
          },
          { timeout: 100_000, intervals: [5_000] },
        )
        .toBe(1);
      await expect(page.getByTestId("module-not-included")).toContainText("The Reports license has ended");
      await expect(sidebar(page).getByRole("link", { name: "Reports" })).toBeVisible();
    } finally {
      await sql("delete from core_platform.entitlements where org_id = $1 and module_id = 'reports'", [demo?.id]);
    }
  });

  test("Admin shows only what the person may use, and is hidden for someone with no Admin action", async ({ page }) => {
    await signInFast(page, "userAdmin");
    await page.goto("/demo/settings/profile");
    const admin = sidebar(page).getByRole("group", { name: "Admin" }).or(sidebar(page).locator("[aria-label=Admin]"));
    await expect(admin.getByRole("button", { name: "Organization" })).toBeVisible();
    await expect(admin.getByRole("button", { name: "General Settings" })).toHaveCount(0);
    await admin.getByRole("button", { name: "Organization" }).click();
    await expect(admin.getByRole("link", { name: "Users" })).toBeVisible();
    await expect(admin.getByRole("link", { name: "Apps" })).toHaveCount(0);
    expect((await page.goto("/demo/admin/general"))?.status()).toBe(404);
    expect((await page.goto("/demo/admin/org/users"))?.status()).toBe(200);

    await page.context().clearCookies();
    await signInFast(page, "noRoles");
    await page.goto("/demo/settings/profile");
    await expect(sidebar(page).getByText("Admin", { exact: true })).toHaveCount(0);
    expect((await page.goto("/demo/admin/org/users"))?.status()).toBe(404);
  });
});
