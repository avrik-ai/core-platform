import { expect, test } from "@playwright/test";

import { catalog } from "./support/catalog";
import { collectErrors, setBrand, setMode, waitForHydration } from "./support/helpers";

for (const entry of catalog) {
  for (const mode of ["light", "dark"] as const) {
    test(`${entry.slug} renders in ${mode} mode with no console errors`, async ({ page }) => {
      const errors = collectErrors(page);
      await setMode(page, mode);
      await page.goto(`/components/${entry.slug}`);
      await waitForHydration(page);

      await expect(page.getByTestId("catalog-entry")).toHaveAttribute("data-slug", entry.slug);
      await expect(page.getByTestId("catalog-example")).toHaveCount(entry.examples.length);
      for (const example of entry.examples) {
        await expect(page.locator(`[data-example="${example.title}"]`)).not.toContainText("Example missing");
      }
      expect(errors).toEqual([]);
    });
  }
}

test("shows a not-found page for an unknown component", async ({ page }) => {
  await page.goto("/components/does-not-exist");
  await expect(page.getByTestId("catalog-not-found")).toBeVisible();
});

test("the sidebar reaches every category and the platform screens", async ({ page }) => {
  await page.goto("/");
  const nav = page.locator("[data-slot=sidebar]");
  for (const label of ["Actions", "Forms and inputs", "Conversation"]) {
    await expect(nav.getByRole("button", { name: label })).toBeVisible();
  }
  await nav.getByRole("button", { name: "Actions" }).click();
  await nav.getByRole("link", { name: "Button", exact: true }).click();
  await expect(page).toHaveURL(/\/components\/button$/);
  await nav.getByRole("link", { name: "Platform screens" }).click();
  await expect(page).toHaveURL(/\/screens$/);
});

test("search finds a component", async ({ page }) => {
  await page.goto("/");
  await waitForHydration(page);
  await page.keyboard.press("Control+j");
  await page.getByPlaceholder("Search components and screens").fill("data table");
  await page.getByRole("option", { name: "Data table" }).click();
  await expect(page).toHaveURL(/\/components\/data-table$/);
});

test("switching mode keeps the current page and scroll position", async ({ page }) => {
  await setMode(page, "light");
  await page.goto("/components/button");
  await waitForHydration(page);
  await page.evaluate(() => window.scrollTo(0, 200));
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(0);

  await page.getByRole("button", { name: /Color mode/ }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page).toHaveURL(/\/components\/button$/);
  expect(await page.evaluate(() => window.scrollY)).toBe(before);
});

test("switching brand keeps the current page and scroll position", async ({ page }) => {
  await page.goto("/components/button");
  await waitForHydration(page);
  await page.evaluate(() => window.scrollTo(0, 200));
  const before = await page.evaluate(() => window.scrollY);

  await page.getByRole("combobox", { name: "Brand" }).click();
  await page.getByRole("option", { name: "CloudOps (placeholder)" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-brand", "cloudops");
  await expect(page).toHaveURL(/\/components\/button$/);
  expect(await page.evaluate(() => window.scrollY)).toBe(before);
});

test("a saved brand applies from the server render", async ({ page, context, baseURL }) => {
  await setBrand(context, "insights", baseURL as string);
  const response = await page.goto("/components/button");
  expect(await response?.text()).toContain('data-brand="insights"');
});

test("an unknown brand cookie falls back to the default brand", async ({ page, context, baseURL }) => {
  await setBrand(context, "not-a-brand", baseURL as string);
  await page.goto("/components/button");
  await expect(page.locator("html")).not.toHaveAttribute("data-brand");
});

test("default controls are dense: no taller than 32 px", async ({ page }) => {
  for (const [slug, locator] of [
    ["button", '[data-example="Default"] [data-slot=button]'],
    ["input", '[data-example="Default"] [data-slot=input]'],
    ["select", '[data-example="Default"] [data-slot=select-trigger]'],
  ] as const) {
    await page.goto(`/components/${slug}`);
    const height = await page
      .locator(locator)
      .first()
      .evaluate((element) => element.getBoundingClientRect().height);
    expect(height, slug).toBeLessThanOrEqual(32);
  }
});

test("the layout matches the template: a sidebar and a 48 px header", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("[data-slot=sidebar]").first()).toBeVisible();
  const height = await page
    .locator("header")
    .first()
    .evaluate((element) => element.getBoundingClientRect().height);
  expect(height).toBe(48);
});
