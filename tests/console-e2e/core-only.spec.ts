/**
 * The console on core-platform alone: with no extension installed and no license, nothing offers single sign-on or
 * domains, the routes the enterprise edition took aren't served, and the permission builder offers the built-in
 * conditions, reads them in plain words and refuses a value the attribute doesn't declare.
 */
import { expect, signInFast, test } from "./support";

test("offers no enterprise sign-in or screens, and offers conditions, with no extension", async ({ page }) => {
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
  await sheet.getByLabel("Name", { exact: true }).fill(`Conditions ${test.info().project.name}`);
  await sheet.getByLabel("Module", { exact: true }).selectOption({ label: "Notes" });
  await sheet.getByLabel("Resource type", { exact: true }).selectOption({ label: "Note" });
  await sheet.getByLabel("View notes", { exact: true }).check();
  await expect(sheet.getByText("Conditions (all must hold)")).toBeVisible();
  await sheet.getByLabel("Attribute is: Attribute", { exact: true }).selectOption({ label: "Visibility" });
  await sheet.getByLabel("Attribute is: Values", { exact: true }).fill("shared");
  await sheet.getByLabel("Tag is: Tag", { exact: true }).fill("team");
  await sheet.getByLabel("Tag is: Values", { exact: true }).fill("data, ml");
  await sheet.getByLabel("Only resources the person created", { exact: true }).check();
  await sheet.getByRole("button", { name: "Review changes" }).click();
  await expect(sheet.getByTestId("summary")).toContainText(
    "where Visibility is Shared, tag team is data or ml and they created it",
  );
  await sheet.getByLabel("Attribute is: Values", { exact: true }).fill("secret");
  await sheet.getByRole("button", { name: "Review changes" }).click();
  await expect(sheet.getByText(`"secret" isn't a possible visibility`).first()).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Save" })).toBeDisabled();

  for (const path of ["/api/core-platform/v1/org/sso/providers", "/api/core-platform/v1/org/domains"]) {
    expect((await page.request.get(path)).status(), path).toBe(404);
  }
});
