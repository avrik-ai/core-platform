import { expect, type Locator, type Page, test } from "@playwright/test";

type Expected = {
  name: string;
  logoLight: string;
  logoDark: string;
  primaryLight: string;
  primaryDark: string;
  chartLight: string;
};

// scripts/test-consumer.ts runs this file once per brand build.
const expected = JSON.parse(process.env.EXPECTED_BRAND ?? "{}") as Expected;

const rawToken = (locator: Locator, name: string) =>
  locator.evaluate((element, token) => getComputedStyle(element).getPropertyValue(token).trim(), name);

/** Paints a color to get its sRGB pixel, because Tailwind may compile a hex value to lab(). */
const pixelOf = (page: Page, color: string) =>
  page.evaluate((value) => {
    const context = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, color);

async function expectSameColor(page: Page, actual: string, wanted: string) {
  const [got, want] = await Promise.all([pixelOf(page, actual), pixelOf(page, wanted)]);
  got.forEach((channel, index) => {
    expect(Math.abs(channel - (want[index] as number)), `${actual} against ${wanted}`).toBeLessThanOrEqual(2);
  });
}

test.describe("light mode", () => {
  test.use({ colorScheme: "light" });

  test("shows the brand's name, logo and colors", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("brand-name")).toHaveText(expected.name);
    const logo = page.getByRole("img", { name: expected.name });
    await expect(logo).toBeVisible();
    await expect(logo).toHaveAttribute("src", expected.logoLight);

    const html = page.locator("html");
    await expectSameColor(page, await rawToken(html, "--primary"), expected.primaryLight);
    await expectSameColor(page, await rawToken(html, "--chart-1"), expected.chartLight);

    const button = await page
      .getByTestId("primary-action")
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    await expectSameColor(page, button, expected.primaryLight);
    const swatch = await page
      .getByTestId("chart-swatch")
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    await expectSameColor(page, swatch, expected.chartLight);
  });

  test("keeps platform defaults for tokens the brand doesn't set", async ({ page }) => {
    await page.goto("/");
    const html = page.locator("html");
    expect(await rawToken(html, "--radius")).toMatch(/^0?\.625rem$/);
    await expectSameColor(page, await rawToken(html, "--card"), "#ffffff");
  });
});

test.describe("dark mode", () => {
  test.use({ colorScheme: "dark" });

  test("shows the brand's dark logo and colors", async ({ page }) => {
    await page.goto("/");
    const logo = page.getByRole("img", { name: expected.name });
    await expect(logo).toBeVisible();
    await expect(logo).toHaveAttribute("src", expected.logoDark);
    await expectSameColor(page, await rawToken(page.locator("html"), "--primary"), expected.primaryDark);
  });
});
