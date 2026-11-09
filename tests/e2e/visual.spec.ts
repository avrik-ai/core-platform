import { expect, type Page, test } from "@playwright/test";

import { catalog, REFERENCE_SCREENS, SAMPLE_BRANDS } from "./support/catalog";
import { setBrand, setMode, waitForHydration } from "./support/helpers";

// Run in the pinned Playwright container, on Chromium only, because font rendering differs across hosts (R19).
test.skip(({ browserName }) => browserName !== "chromium", "Visual snapshots run on Chromium only.");
test.skip(() => !process.env.VISUAL, "Run with VISUAL=1 in the Playwright container.");

const MODES = ["light", "dark"] as const;
const WIDGETS = catalog.filter((entry) => entry.kind === "widget");

async function capture(page: Page, name: string) {
  await waitForHydration(page);
  // Recharts animates in JavaScript, which Playwright's `animations: "disabled"` can't stop.
  if (await page.locator(".recharts-surface").count()) await page.waitForTimeout(3000);
  await expect(page).toHaveScreenshot(`${name}.png`, { fullPage: true, animations: "disabled", timeout: 15_000 });
}

for (const mode of MODES) {
  for (const entry of catalog) {
    test(`catalog ${entry.slug} ${mode}`, async ({ page }) => {
      await setMode(page, mode);
      await page.goto(`/components/${entry.slug}`);
      await capture(page, `default-${mode}-${entry.slug}`);
    });
  }
  for (const screen of REFERENCE_SCREENS) {
    test(`screen ${screen.id} ${mode}`, async ({ page }) => {
      await setMode(page, mode);
      await page.goto(screen.path);
      await capture(page, `default-${mode}-screen-${screen.id}`);
    });
  }
  for (const brand of SAMPLE_BRANDS) {
    for (const entry of WIDGETS) {
      test(`${brand} ${entry.slug} ${mode}`, async ({ page, context, baseURL }) => {
        await setBrand(context, brand, baseURL as string);
        await setMode(page, mode);
        await page.goto(`/components/${entry.slug}`);
        await capture(page, `${brand}-${mode}-${entry.slug}`);
      });
    }
    for (const screen of REFERENCE_SCREENS) {
      test(`${brand} screen ${screen.id} ${mode}`, async ({ page, context, baseURL }) => {
        await setBrand(context, brand, baseURL as string);
        await setMode(page, mode);
        await page.goto(screen.path);
        await capture(page, `${brand}-${mode}-screen-${screen.id}`);
      });
    }
  }
}
