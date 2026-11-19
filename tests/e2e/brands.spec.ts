import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { ALL_BRANDS, REFERENCE_SCREENS } from "./support/catalog";
import { setBrand, setMode, waitForHydration } from "./support/helpers";

/**
 * Every playground brand on every playground screen (feature 007, T078, SC-008, research R17): the console shell with
 * the Notes views, the Notes App settings tab, and the platform screens take on the brand's name and logo, keep the
 * brand on <html>, and pass axe in both modes.
 */
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const NAMES: Record<(typeof ALL_BRANDS)[number], string> = {
  default: "core-platform",
  studio: "Studio (placeholder)",
  cloudops: "CloudOps (placeholder)",
  insights: "Insights (placeholder)",
  forecast: "Forecast (placeholder)",
  compliance: "Compliance (placeholder)",
};

const SCREENS = [
  { id: "console", path: "/console", ready: "notes" },
  { id: "console-settings", path: "/console?view=settings", ready: "settings" },
  ...REFERENCE_SCREENS.map((screen) => ({ id: screen.id, path: screen.path, ready: null })),
  { id: "screens", path: "/screens", ready: null },
] as const;

/** The brand's logo, or for the default brand (which has none) its name as text. */
async function expectBrand(page: Page, brand: (typeof ALL_BRANDS)[number]) {
  const name = NAMES[brand];
  if (brand === "default") {
    await expect(page.locator("html")).not.toHaveAttribute("data-brand");
    await expect(page.getByText(name, { exact: true }).filter({ visible: true }).first()).toBeVisible();
    return;
  }
  await expect(page.locator("html")).toHaveAttribute("data-brand", brand);
  const logo = page.getByRole("img", { name, exact: true }).filter({ visible: true }).first();
  await expect(logo).toBeVisible();
  expect(await logo.getAttribute("src")).toMatch(new RegExp(`^/brands/${brand}/`));
}

for (const brand of ALL_BRANDS) {
  test.describe(`${brand} brand`, () => {
    for (const mode of ["light", "dark"] as const) {
      for (const screen of SCREENS) {
        test(`${screen.id} shows the brand and passes axe in ${mode} mode`, async ({ page, context, baseURL }) => {
          if (brand !== "default") await setBrand(context, brand, baseURL as string);
          await setMode(page, mode);
          await page.goto(screen.path);
          await waitForHydration(page);
          if (screen.ready === "notes") {
            await expect(page.getByRole("link", { name: "Quarterly pipeline review" })).toBeVisible();
            await expect(
              page.getByRole("navigation", { name: "App home" }).getByRole("link", { name: "Notes" }),
            ).toBeVisible();
          }
          if (screen.ready === "settings") await expect(page.getByTestId("notes-settings-tab")).toBeVisible();
          await expectBrand(page, brand);
          const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
          const summary = violations.map((violation) => ({
            rule: violation.id,
            targets: violation.nodes.slice(0, 5).map((node) => node.target.join(" ")),
          }));
          expect(summary).toEqual([]);
        });
      }
    }
  });
}

test("the console page's palette lists the mock pages and Apps, and no orgs, without a request", async ({ page }) => {
  const api: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) api.push(request.url());
  });
  await page.goto("/console");
  await waitForHydration(page);
  await page.getByRole("button", { name: /Search/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("option", { name: "Users" })).toBeVisible();
  await expect(dialog.getByRole("option", { name: "Support" })).toBeVisible();
  // Feature 013: there's no org selector, in search either.
  await expect(dialog.getByText("Organizations")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Theme" }).click();
  await page.getByRole("menuitemradio", { name: /Dark/ }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect(api).toEqual([]);
});
