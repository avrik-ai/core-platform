import { expect, type Page, test } from "@playwright/test";

import { ALL_BRANDS, catalog, REFERENCE_SCREENS } from "./support/catalog";
import { setBrand, setMode, waitForHydration } from "./support/helpers";

// Run in the pinned Playwright container, on Chromium only, because font rendering differs across hosts (R19).
test.skip(({ browserName }) => browserName !== "chromium", "Visual snapshots run on Chromium only.");
test.skip(() => !process.env.VISUAL, "Run with VISUAL=1 in the Playwright container.");

const MODES = ["light", "dark"] as const;

/** The shell with a Notes page, the sign-in page, a Settings screen, and the Admin Users screen. */
const BRAND_VIEWS = [
  { id: "console-notes", path: "/console" },
  { id: "sign-in", path: "/screens/sign-in" },
  { id: "settings", path: "/console?view=settings" },
  { id: "users", path: "/screens/users" },
] as const;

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
  // Four views per brand and mode, 48 in all (feature 007, research R17).
  for (const brand of ALL_BRANDS) {
    for (const view of BRAND_VIEWS) {
      test(`brand ${brand} ${view.id} ${mode}`, async ({ page, context, baseURL }) => {
        if (brand !== "default") await setBrand(context, brand, baseURL as string);
        await setMode(page, mode);
        await page.goto(view.path);
        await capture(page, `brand-${brand}-${mode}-${view.id}`);
      });
    }
  }
}
