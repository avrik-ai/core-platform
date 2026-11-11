/**
 * User Story 3 (feature 007, task T047, quickstart scenarios 9 to 14): breadcrumbs, the command palette, shared
 * links and org switching, the second-tab guard, return after sign-in, theme and density, narrow screens, the App
 * opened from a link, errors and loading inside the shell, and "no access yet".
 */
import type { Page } from "@playwright/test";

import { BASE_URL, expect, signInAs, signInFast, test } from "./support";

const sidebar = (page: Page) => page.locator("[data-sidebar=sidebar]");
const breadcrumb = (page: Page) => page.getByRole("navigation", { name: "breadcrumb" });

test.describe("finding your way around", () => {
  test("breadcrumbs name the org, App, module and page", async ({ page }) => {
    await signInFast(page, "owner");
    await page.goto("/demo/sales/notes/notebooks");
    await expect(breadcrumb(page)).toHaveText(/Demo.*Sales.*Notes.*Notebooks/);
    await page.goto("/demo/admin/security/roles");
    await expect(breadcrumb(page)).toHaveText(/Demo.*Admin.*Security.*Roles/);
  });

  test("the command palette opens from the keyboard and the header, and finds pages and Apps", async ({ page }) => {
    await signInFast(page, "owner");
    await page.goto("/demo/sales/home");
    await page.waitForLoadState("networkidle");
    await page.keyboard.press("ControlOrMeta+j");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByPlaceholder("Search pages, Apps and organizations…").fill("noteb");
    await expect(dialog.getByRole("option", { name: /Notebooks/ })).toBeVisible();
    await dialog.getByPlaceholder("Search pages, Apps and organizations…").fill("Marketing");
    await dialog.getByRole("option", { name: /Marketing/ }).click();
    await expect(page).toHaveURL(/\/demo\/marketing\/home/);

    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Search pages, Apps and organizations" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("a shared link opens the same page for another member, switches org first when needed, and is not found otherwise", async ({
    browser,
  }) => {
    const address = "/demo/sales/notes/notes";
    const viewer = await (await browser.newContext()).newPage();
    await signInFast(viewer, "notesViewerInSales");
    await viewer.goto(address);
    await expect(viewer.getByText("Notes in this App")).toBeVisible();

    // A member of Demo whose session is in another org: the switch step, then the page.
    const other = await (await browser.newContext()).newPage();
    await signInFast(other, "otherOrg");
    const [otherOrg] = await (await other.request.get("/api/core-platform/v1/me/orgs"))
      .json()
      .then((body: { items: { id: string; slug: string }[] }) => body.items.filter((org) => org.slug === "other"));
    await other.request.post("/api/auth/core-platform/switch-org", {
      data: { orgId: otherOrg?.id },
      headers: { origin: BASE_URL },
    });
    await other.goto(address);
    await expect(other.getByText("Notes in this App")).toBeVisible();
    await expect(other).toHaveURL(new RegExp(`${address}$`));

    // Someone who isn't a member of the org.
    const owner = await (await browser.newContext()).newPage();
    await signInFast(owner, "owner");
    expect((await owner.goto("/other/settings/profile"))?.status()).toBe(404);
  });

  test("a tab left on one org can't act after another tab switches org", async ({ browser }) => {
    const context = await browser.newContext();
    const tabA = await context.newPage();
    await signInFast(tabA, "otherOrg");
    const orgs = (await (await tabA.request.get("/api/core-platform/v1/me/orgs")).json()) as {
      items: { id: string; slug: string }[];
    };
    const other = orgs.items.find((org) => org.slug === "other");
    const demo = orgs.items.find((org) => org.slug === "demo");
    await tabA.goto("/other/admin/org/teams");
    await expect(tabA.getByRole("button", { name: "New team" })).toBeVisible();

    const tabB = await context.newPage();
    await tabB.goto("/demo/sales/notes/notes");
    await expect(tabB.getByText("Notes in this App")).toBeVisible();
    expect(other && demo).toBeTruthy();

    await tabA.getByRole("button", { name: "New team" }).click();
    await tabA.getByLabel("Name").fill("Created in the wrong org");
    await tabA.getByRole("button", { name: "Create team" }).click();
    await expect(tabA.getByText("This page is for Other Org. Reload to continue.")).toBeVisible();
  });

  test("signing in returns to the page that was asked for", async ({ page }) => {
    await page.goto("/demo/sales/notes/notebooks");
    await expect(page).toHaveURL(/\/sign-in\?callbackURL=/);
    await signInAs(page, "owner", "/demo/sales/notes/notebooks");
    await expect(page).toHaveURL(/\/demo\/sales\/notes\/notebooks$/);
  });

  test("theme and density follow the person's preferences on every device", async ({ browser }) => {
    const first = await (await browser.newContext()).newPage();
    await signInFast(first, "userAdmin");
    await first.goto("/demo/settings/preferences");
    await first.locator("#pref-theme").selectOption("dark");
    await first.locator("#pref-density").selectOption("comfortable");
    await first.getByRole("button", { name: "Save preferences" }).click();
    await expect(first.getByText(/saved/i)).toBeVisible();

    const second = await (await browser.newContext()).newPage();
    await signInFast(second, "userAdmin");
    await second.goto("/demo/settings/profile");
    await expect(second.locator("html")).toHaveAttribute("data-density", "comfortable");
    await expect(second.locator("html")).toHaveClass(/dark/);

    await second.goto("/demo/settings/preferences");
    await second.locator("#pref-theme").selectOption("system");
    await second.locator("#pref-density").selectOption("compact");
    await second.getByRole("button", { name: "Save preferences" }).click();
  });

  test("on a narrow screen the sidebar opens as a drawer from the header", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInFast(page, "owner");
    await page.goto("/demo/sales/home");
    await expect(page.getByRole("link", { name: "Notebooks" })).toBeHidden();
    await page.getByRole("button", { name: "Toggle the sidebar" }).click();
    await expect(page.getByRole("dialog").getByRole("link", { name: "Notebooks" })).toBeVisible();
  });

  test("an App opened from a link becomes the one the person returns to", async ({ browser }) => {
    const page = await (await browser.newContext()).newPage();
    await signInFast(page, "otherOrg");
    const demo = (
      (await (await page.request.get("/api/core-platform/v1/me/orgs")).json()) as {
        items: { id: string; slug: string }[];
      }
    ).items.find((org) => org.slug === "demo");
    await page.request.post("/api/auth/core-platform/switch-org", {
      data: { orgId: demo?.id },
      headers: { origin: BASE_URL },
    });
    await page.goto("/demo/sales/home");
    await page.waitForLoadState("networkidle");
    await page.goto("/");
    await expect(page).toHaveURL(/\/demo\/sales\/home$/);
  });

  test("an error, a slow page and a missing record stay inside the shell", async ({ page }) => {
    await signInFast(page, "owner");
    await page.goto("/demo/sales/testing/boom");
    await expect(page.getByTestId("console-error")).toBeVisible();
    await sidebar(page).getByRole("link", { name: "Notebooks" }).click();
    await expect(page.getByText("The notebooks in this App.")).toBeVisible();

    await page.goto("/demo/sales/testing/slow");
    await expect(sidebar(page)).toBeVisible();
    await expect(page.getByTestId("slow-done")).toBeVisible({ timeout: 10_000 });

    const response = await page.goto("/demo/sales/notes/notes/00000000-0000-7000-8000-000000000000");
    expect(response?.status()).toBe(404);
    await expect(page.getByTestId("console-not-found")).toBeVisible();
    await expect(sidebar(page)).toBeVisible();
  });

  test("a member with no roles sees 'no access yet' in the shell, with no module nav or Admin", async ({ page }) => {
    await signInFast(page, "noRoles");
    await page.goto("/demo");
    await expect(page.getByText(/don't have access/i).first()).toBeVisible();
    await expect(sidebar(page).getByRole("link", { name: "Notes", exact: true })).toHaveCount(0);
    await expect(sidebar(page).getByText("Admin", { exact: true })).toHaveCount(0);
  });
});
