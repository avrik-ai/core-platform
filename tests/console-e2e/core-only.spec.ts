/**
 * The console on core-platform alone (feature 012, US1, task T022): with no extension installed, nothing offers single
 * sign-on, domains or condition rules, and the routes the enterprise edition took aren't served.
 */
import { expect, signInFast, test } from "./support";

test("offers no enterprise sign-in, screens or conditions with no extension", async ({ page }) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Sign in to your account" })).toBeVisible();
  await expect(page.getByRole("button", { name: /single sign-on|SSO/i })).toHaveCount(0);

  await signInFast(page, "owner");
  await page.goto("/demo/admin/security/roles");
  const sidebar = page.locator("[data-sidebar=sidebar]");
  await expect(sidebar.getByRole("link", { name: "Roles" })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: /Single sign-on/ })).toHaveCount(0);

  await page.goto("/demo/admin/org/tenant");
  await expect(page.getByTestId("org-tenant-screen")).toBeVisible();
  await expect(page.getByText("Domains", { exact: true })).toHaveCount(0);

  await page.goto("/demo/admin/security/policies");
  await page.getByRole("button", { name: "New permission set" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Module", { exact: true }).selectOption({ label: "Notes" });
  await expect(sheet.getByText("Conditions (all must hold)")).toHaveCount(0);

  for (const path of ["/api/core-platform/v1/org/sso/providers", "/api/core-platform/v1/org/domains"]) {
    expect((await page.request.get(path)).status(), path).toBe(404);
  }
});
