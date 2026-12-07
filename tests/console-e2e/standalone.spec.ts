/**
 * User Story 4 (feature 007, task T056, SC-003): the same notes module, unchanged, in a host console with other modules
 * and in a standalone console of its own. `pnpm test:console-e2e --grep @notes` runs the Notes tests in the reference
 * console; with CONSOLE=standalone, the same tests run against examples/standalone.
 */
import type { Page } from "@playwright/test";

import { expect, signInFast, test } from "./support";

const standalone = process.env.CONSOLE === "standalone";
const groupLabels = (page: Page) => page.locator("[data-sidebar=sidebar] [data-sidebar=group-label]");

test("Notes is grouped under its name in the host, and shown directly when it's the only module @notes", async ({
  page,
}) => {
  await signInFast(page, "owner");
  await page.goto("/demo/sales/home");
  await expect(page.locator("[data-sidebar=sidebar]").getByRole("link", { name: "Notebooks" })).toBeVisible();
  const labels = await groupLabels(page).allTextContents();
  if (standalone) {
    expect(labels).not.toContain("Notes");
  } else {
    expect(labels).toEqual(expect.arrayContaining(["Notes", "Status"]));
  }
});

test("offers single sign-on only in the console that includes it @notes", async ({ page }) => {
  // The reference console has identityProviders(); the standalone one doesn't (docs/identity-providers.md).
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Sign in to your account" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with single sign-on" })).toHaveCount(standalone ? 0 : 1);

  await signInFast(page, "owner");
  // A group's links show on its own pages.
  const items = [
    { on: "security/roles", name: "Single sign-on and SCIM" },
    { on: "org/tenant", name: "Domains" },
  ];
  for (const { on, name } of items) {
    await page.goto(`/demo/admin/${on}`);
    const sidebar = page.locator("[data-sidebar=sidebar]");
    await expect(sidebar.locator(`a[href$="/admin/${on}"]`)).toBeVisible();
    await expect(sidebar.getByRole("link", { name, exact: true })).toHaveCount(standalone ? 0 : 1);
  }
  for (const path of ["/org/sso/providers", "/org/domains", "/org/scim/tokens"]) {
    const response = await page.request.get(`/api/core-platform/v1${path}`);
    expect(response.status(), path).toBe(standalone ? 404 : 200);
  }
});
