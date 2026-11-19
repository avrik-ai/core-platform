/**
 * A single-org installation in the browser (feature 013, tasks T015 and T039, SC-001, SC-002): run with
 * CORE_PLATFORM_ORG_MODE=single, which the config serves this spec alone for. As each built-in role, no page shows an
 * org selector, an org in an address or in search, a create-org or deletion entry, or the org in breadcrumbs; Admin
 * reads "Settings"; Settings reads "About this installation"; a member lands in their App in one step; and before the
 * org exists every page is the setup page. The changed screens pass axe in light and dark mode.
 */
import type { Page } from "@playwright/test";

import { axe, expect, type Kind, signInAs, signInFast, sql, test } from "./support";

test.describe.configure({ mode: "serial" });

const PAGES = [
  "/",
  "/sales/home",
  "/sales/notes/notebooks",
  "/settings/profile",
  "/settings/organization",
  "/admin/general",
  "/admin/org/users",
  "/admin/security/roles",
];
const KINDS: Kind[] = ["owner", "securityAdmin", "userAdmin", "notesViewerInSales", "noRoles"];

async function expectNoOrg(page: Page, path: string) {
  await expect(page.getByRole("button", { name: /^Organization:/ }), path).toHaveCount(0);
  const hrefs = await page.locator("a[href]").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  expect(
    hrefs.filter((href) => href === "/demo" || href?.startsWith("/demo/")),
    path,
  ).toEqual([]);
  expect(
    hrefs.filter((href) => href?.startsWith("/orgs/")),
    path,
  ).toEqual([]);
  await expect(page.getByRole("button", { name: /Delete organization/ }), path).toHaveCount(0);
  const crumbs = page.getByRole("navigation", { name: "breadcrumb" });
  if (await crumbs.count()) await expect(crumbs.getByText("Demo", { exact: true }), path).toHaveCount(0);
}

for (const kind of KINDS) {
  test(`shows no org anywhere, as ${kind}`, async ({ page }) => {
    await signInFast(page, kind);
    for (const path of PAGES) {
      const response = await page.goto(path);
      const landed = new URL(page.url()).pathname;
      expect(landed === "/demo" || landed.startsWith("/demo/"), `${path} → ${landed}`).toBe(false);
      if (response?.status() === 404) continue;
      await expectNoOrg(page, path);
    }
  });
}

test("reads as the installation's: Admin's Settings group, About this installation, no orgs in search", async ({
  page,
}) => {
  await signInFast(page, "owner");
  await page.goto("/admin/general");
  const sidebar = page.locator("[data-sidebar=sidebar]");
  await expect(sidebar.getByText("Settings", { exact: true }).first()).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "Organization", exact: true })).toHaveCount(0);
  await page.goto("/settings/organization");
  await expect(page.getByText("About this installation").first()).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog").getByText("Organizations")).toHaveCount(0);
});

test("redirects an address that names the org to the same page without it", async ({ page }) => {
  await signInFast(page, "owner");
  await page.goto("/demo/admin/general");
  await expect(page).toHaveURL(/\/admin\/general$/);
});

test("lands a member in their App in one step after signing in (SC-002)", async ({ page }) => {
  await signInAs(page, "notesViewerInSales");
  await expect(page).toHaveURL(/^[^?]*\/sales(\/|$)/);
});

for (const mode of ["light", "dark"] as const) {
  test(`About this installation passes axe in ${mode} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: mode });
    await signInFast(page, "owner");
    await page.goto("/settings/organization");
    await expect(page.getByText("About this installation").first()).toBeVisible();
    await axe(page);
  });
}

test("shows the setup page on every page until the org exists, and it passes axe", async ({ page }) => {
  // The seeded org, taken away for this test only: a single-org installation with none.
  await sql("update core_platform.orgs set removed_at = now() where slug = 'demo'");
  try {
    for (const path of ["/", "/sign-in", "/admin/general"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: "Set up this installation" }), path).toBeVisible();
      await expect(page.getByTestId("setup-command")).toContainText("core-platform org create");
    }
    for (const mode of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: mode });
      await page.goto("/sign-in");
      await expect(page.getByRole("heading", { name: "Set up this installation" })).toBeVisible();
      await axe(page);
    }
  } finally {
    await sql("update core_platform.orgs set removed_at = null where slug = 'demo'");
  }
});
