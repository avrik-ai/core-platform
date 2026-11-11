/**
 * Accessibility across the console's states (feature 007, task T083, SC-008): the shell with the sidebar open and
 * collapsed and the palette open, the App home with tabs, "not included", the org switch step, not found, the error
 * state, and the two security screens. Every one runs in light and dark mode. The suite runs in the reference
 * console's default brand, and again with CONSOLE_BRAND=second for the second brand.
 */
import type { Page } from "@playwright/test";

import { axe, expect, signInFast, test } from "./support";

const sidebar = (page: Page) => page.locator("[data-sidebar=sidebar]");

/**
 * Waits for the sidebar's group labels to finish fading, out when it collapses and in when it expands, so axe doesn't
 * measure their contrast part-way through.
 */
async function labelsAt(page: Page, opacity: "0" | "1") {
  await expect
    .poll(() =>
      page
        .locator("[data-sidebar=group-label]")
        .evaluateAll((labels, value) => labels.every((label) => getComputedStyle(label).opacity === value), opacity),
    )
    .toBe(true);
}

for (const mode of ["light", "dark"] as const) {
  test.describe(`${mode} mode`, () => {
    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ colorScheme: mode });
    });

    test("the App home with tabs, with the sidebar open, then collapsed, then with the palette open", async ({
      page,
    }) => {
      await signInFast(page, "owner");
      await page.goto("/demo/sales/home");
      await expect(page.getByRole("navigation", { name: "App home" })).toBeVisible();
      await axe(page);

      await page.getByRole("button", { name: "Toggle Sidebar" }).first().click();
      await expect(page.locator("[data-state=collapsed]").first()).toBeAttached();
      // The group labels fade out when the sidebar collapses; axe would measure their contrast part-way through.
      await labelsAt(page, "0");
      await axe(page);
      await page.getByRole("button", { name: "Toggle Sidebar" }).first().click();
      await expect(page.locator("[data-state=expanded]").first()).toBeAttached();
      await labelsAt(page, "1");

      await page.keyboard.press("ControlOrMeta+k");
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(page.getByRole("option").first()).toBeVisible();
      await axe(page);
    });

    test("a module page, and a paid module that isn't included", async ({ page }) => {
      await signInFast(page, "owner");
      await page.goto("/demo/sales/notes/notes");
      await expect(page.getByText("Notes in this App")).toBeVisible();
      await axe(page);
      await page.goto("/demo/sales/reports/reports");
      await expect(page.getByTestId("module-not-included")).toBeVisible();
      await axe(page);
    });

    test("not found and the error state, inside the shell", async ({ page }) => {
      await signInFast(page, "owner");
      const response = await page.goto("/demo/sales/notes/notes/00000000-0000-7000-8000-000000000000");
      expect(response?.status()).toBe(404);
      await expect(page.getByTestId("console-not-found")).toBeVisible();
      await expect(sidebar(page)).toBeVisible();
      await axe(page);
      await page.goto("/demo/sales/testing/boom");
      await expect(page.getByTestId("console-error")).toBeVisible();
      await axe(page);
    });

    test("the org switch step", async ({ page }) => {
      await signInFast(page, "otherOrg");
      // Make Other Org current, then hold the switch back to Demo so the step stays on screen.
      await page.goto("/other/admin/org/teams");
      await expect(page.getByRole("button", { name: "New team" })).toBeVisible();
      await page.route("**/api/auth/core-platform/switch-org", () => new Promise(() => undefined));
      await page.goto("/demo/sales/notes/notes", { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("status").filter({ hasText: /Switching to/ })).toBeVisible();
      await axe(page);
    });

    test("Org tenant and Single sign-on and SCIM", async ({ page }) => {
      await signInFast(page, "owner");
      await page.goto("/demo/admin/org/tenant");
      await expect(page.getByTestId("org-tenant-screen")).toBeVisible();
      await axe(page);
      await page.goto("/demo/admin/security/sso");
      await expect(page.getByTestId("single-sign-on-screen")).toBeVisible();
      await axe(page);
    });
  });
}
