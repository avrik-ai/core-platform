import { expect, test } from "@playwright/test";

import { PLAYGROUND_BRANDS, REFERENCE_SCREENS } from "./support/catalog";
import { collectErrors, setBrand, setMode, waitForHydration } from "./support/helpers";

test.describe("screens area @cross-browser", () => {
  test("lists every planned screen with its status and delivering feature", async ({ page }) => {
    await page.goto("/screens");
    const rows = page.getByTestId("screen-entry");
    await expect(rows).toHaveCount(24);
    await expect(page.getByTestId("screen-entry").filter({ hasText: "Roles" })).toContainText("Unavailable");
    await expect(page.getByTestId("screen-entry").filter({ hasText: "Roles" })).toContainText("feature 004");
  });

  test("shows only the three previews as available, and links to them", async ({ page }) => {
    await page.goto("/screens");
    const previews = page.locator('[data-testid=screen-entry][data-status="preview"]');
    await expect(previews).toHaveCount(3);
    await expect(previews.getByRole("link")).toHaveCount(3);
    const unavailable = page.locator('[data-testid=screen-entry][data-status="unavailable"]');
    await expect(unavailable).toHaveCount(21);
    await expect(unavailable.getByRole("link")).toHaveCount(0);
  });
});

for (const screen of REFERENCE_SCREENS) {
  test.describe(`${screen.id} @cross-browser`, () => {
    for (const mode of ["light", "dark"] as const) {
      test(`shows the preview marker in ${mode} mode with no errors`, async ({ page }) => {
        const errors = collectErrors(page);
        await setMode(page, mode);
        await page.goto(screen.path);
        await waitForHydration(page);
        await expect(page.getByText("Mock data preview")).toBeVisible();
        expect(errors).toEqual([]);
      });
    }

    for (const brand of PLAYGROUND_BRANDS) {
      test(`works under the ${brand} brand`, async ({ page, context, baseURL }) => {
        await setBrand(context, brand, baseURL as string);
        await page.goto(screen.path);
        await expect(page.getByText("Mock data preview")).toBeVisible();
        await expect(page.locator("html")).toHaveAttribute("data-brand", brand);
      });
    }
  });
}

for (const screen of REFERENCE_SCREENS.filter((candidate) => candidate.hasData)) {
  test.describe(`${screen.id} states @cross-browser`, () => {
    for (const state of ["loading", "empty", "error"] as const) {
      test(`shows ${state} from the URL`, async ({ page }) => {
        await page.goto(`${screen.path}?state=${state}`);
        await expect(page.locator(`[data-widget-state=${state}]`)).toBeVisible();
      });
    }

    test("shows normal data for an unknown state", async ({ page }) => {
      await page.goto(`${screen.path}?state=not-a-state`);
      await expect(page.locator("tbody tr").first()).toBeVisible();
      await expect(page.locator("[data-widget-state]")).toHaveCount(0);
    });

    test("the marker's control changes the state and the URL", async ({ page }) => {
      await page.goto(screen.path);
      await waitForHydration(page);
      const control = page.getByRole("group", { name: "Preview state" });
      await control.getByRole("radio", { name: "Error" }).click();
      await expect(page.locator("[data-widget-state=error]")).toBeVisible();
      await expect(page).toHaveURL(/state=error/);
      await control.getByRole("radio", { name: "Normal" }).click();
      await expect(page.locator("tbody tr").first()).toBeVisible();
      await expect(page).not.toHaveURL(/state=/);
    });
  });
}

test.describe("users screen @cross-browser", () => {
  test("column filters narrow the rows", async ({ page }) => {
    await page.goto("/screens/users");
    await expect(page.getByText("10,000 rows")).toBeVisible();
    await page.getByRole("combobox", { name: "Role" }).click();
    await page.getByRole("option", { name: "Owner" }).click();
    const text = await page.getByText(/^[\d,]+ rows$/).textContent();
    const count = Number(text?.replace(/\D/g, ""));
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(10_000);
    for (const cell of await page.locator("tbody tr td:nth-child(4)").all()) await expect(cell).toHaveText("Owner");
  });

  test("shows at least 20 rows at once on a 1080p display", async ({ page }) => {
    await page.goto("/screens/users");
    await waitForHydration(page);
    const visible = await page.locator("[data-slot=data-table-scroll]").evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const bottom = Math.min(bounds.bottom, window.innerHeight);
      return [...element.querySelectorAll("tbody tr")].filter((row) => {
        const rect = row.getBoundingClientRect();
        return rect.top >= bounds.top && rect.bottom <= bottom;
      }).length;
    });
    expect(visible).toBeGreaterThanOrEqual(20);
  });
});

test.describe("audit log screen @cross-browser", () => {
  test("the decision filter narrows the rows", async ({ page }) => {
    await page.goto("/screens/audit-log");
    await page.getByRole("combobox", { name: "Decision" }).click();
    await page.getByRole("option", { name: "Deny" }).click();
    for (const cell of await page.locator("tbody tr td:nth-child(5)").all()) await expect(cell).toHaveText("Deny");
  });

  test("the date range narrows the rows", async ({ page }) => {
    await page.goto("/screens/audit-log");
    const before = await page.getByText(/^[\d,]+ rows$/).textContent();
    await page.getByRole("button", { name: "Select dates" }).click();
    await page.getByRole("button", { name: "Last 7 days" }).click();
    await expect(page.getByText(/^[\d,]+ rows$/)).not.toHaveText(before ?? "");
  });
});
