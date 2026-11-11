/**
 * Admin items whose action can be granted per App (feature 008, task T028, FR-038, research R2): an App Admin of Sales
 * sees Service accounts, Cloud accounts and the Audit log in the Admin menu and opens them for Sales only; a member with no Admin
 * action sees neither, and opening them is not found.
 */
import type { Page } from "@playwright/test";

import { expect, signInFast, test } from "./support";

const sidebar = (page: Page) => page.locator("[data-sidebar=sidebar]");

test("an App Admin sees and opens Service accounts, Cloud accounts and the Audit log", async ({ page }) => {
  await signInFast(page, "appAdminInSales");
  await page.goto("/demo/sales/home");
  const admin = sidebar(page);
  await admin.getByRole("button", { name: "Organization", exact: true }).click();
  await expect(admin.getByRole("link", { name: "Service accounts and API keys" })).toBeVisible();
  await expect(admin.getByRole("link", { name: "Users" })).toHaveCount(0);
  await admin.getByRole("button", { name: "Cloud Settings", exact: true }).click();
  await expect(admin.getByRole("link", { name: "Cloud accounts" })).toBeVisible();
  await admin.getByRole("button", { name: "Security", exact: true }).click();
  await expect(admin.getByRole("link", { name: "Audit log" })).toBeVisible();
  await expect(admin.getByRole("link", { name: "Roles" })).toHaveCount(0);

  await admin.getByRole("link", { name: "Service accounts and API keys" }).click();
  await expect(page).toHaveURL(/\/demo\/admin\/org\/service-accounts$/);
  await expect(page.getByText("Service accounts and API keys").first()).toBeVisible();
  await expect(page.getByText(/No service accounts yet|Service accounts/).first()).toBeVisible();
  // Only Sales is offered for a new one.
  await page
    .getByRole("button", { name: /New service account|Create a service account/ })
    .first()
    .click();
  await expect(
    page.getByRole("dialog", { name: "New service account" }).getByLabel("Belongs to").locator("option"),
  ).toHaveText(["App Sales"]);
  await page.keyboard.press("Escape");

  expect((await page.goto("/demo/admin/cloud/accounts"))?.status()).toBe(200);
  await expect(page.getByText("Cloud accounts").first()).toBeVisible();
  expect((await page.goto("/demo/admin/security/audit"))?.status()).toBe(200);
  await expect(page.getByText("Showing records for: Sales")).toBeVisible();
  expect((await page.goto("/demo/admin/org/users"))?.status()).toBe(404);
});

test("a member with no Admin action sees neither, and opening them is not found", async ({ page }) => {
  await signInFast(page, "notesViewerInSales");
  await page.goto("/demo/sales/home");
  await expect(sidebar(page).getByRole("link", { name: "Service accounts and API keys" })).toHaveCount(0);
  await expect(sidebar(page).getByRole("link", { name: "Cloud accounts" })).toHaveCount(0);
  await expect(sidebar(page).getByRole("link", { name: "Audit log" })).toHaveCount(0);
  expect((await page.goto("/demo/admin/org/service-accounts"))?.status()).toBe(404);
  expect((await page.goto("/demo/admin/cloud/accounts"))?.status()).toBe(404);
  expect((await page.goto("/demo/admin/security/audit"))?.status()).toBe(404);
});
