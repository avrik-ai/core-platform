import { expect, type Page, test } from "@playwright/test";

const SLOW_ACTION_MS = 1000;

async function openExample(page: Page, slug: string, title: string) {
  await page.goto(`/components/${slug}`);
  const example = page.locator(`[data-testid=catalog-example][data-example="${title}"]`);
  await example.scrollIntoViewIfNeeded();
  return example;
}

/** Measures from the action until the row count or first row changes, or until the visible state settles. */
async function timed(action: () => Promise<void>, settled: () => Promise<void>) {
  const start = Date.now();
  await action();
  await settled();
  return Date.now() - start;
}

test.describe("data table @widgets @cross-browser", () => {
  test("shows at least 20 rows at once on a 1080p display", async ({ page }) => {
    const example = await openExample(page, "data-table", "Default");
    const scroller = example.locator("[data-slot=data-table-scroll]");
    await scroller.evaluate((element) => element.scrollIntoView({ block: "start" }));
    const visible = await scroller.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const bottom = Math.min(bounds.bottom, window.innerHeight);
      return [...element.querySelectorAll("tbody tr")].filter((row) => {
        const rect = row.getBoundingClientRect();
        return rect.top >= bounds.top && rect.bottom <= bottom;
      }).length;
    });
    expect(visible).toBeGreaterThanOrEqual(20);
  });

  test("uses 32 px rows", async ({ page }) => {
    const example = await openExample(page, "data-table", "Default");
    const height = await example
      .locator("tbody tr")
      .first()
      .evaluate((row) => row.getBoundingClientRect().height);
    expect(height).toBeLessThanOrEqual(33);
  });

  test("keeps the header visible while rows scroll", async ({ page }) => {
    const example = await openExample(page, "data-table", "Default");
    const scroller = example.locator("[data-slot=data-table-scroll]");
    const header = example.locator("thead");
    await scroller.evaluate((element) => {
      element.scrollTop = 400;
    });
    const [headerTop, scrollerTop] = await Promise.all([
      header.evaluate((element) => element.getBoundingClientRect().top),
      scroller.evaluate((element) => element.getBoundingClientRect().top),
    ]);
    expect(Math.abs(headerTop - scrollerTop)).toBeLessThanOrEqual(1);
    await expect(header.getByText("Name")).toBeInViewport();
  });

  test("scrolls wide content inside its container, not the page", async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 900 });
    const example = await openExample(page, "data-table", "Default");
    const scroller = example.locator("[data-slot=data-table-scroll]");
    const canScroll = await scroller.evaluate((element) => element.scrollWidth > element.clientWidth);
    expect(canScroll).toBe(true);
    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(pageOverflow).toBeLessThanOrEqual(0);
  });

  test("truncates long text and keeps the full value available", async ({ page }) => {
    const example = await openExample(page, "data-table", "Long text");
    const cell = example.locator("tbody td[title]").first();
    const title = await cell.getAttribute("title");
    expect(title?.length).toBeGreaterThan(80);
    const clipped = await cell
      .locator("[data-slot=data-table-text]")
      .evaluate((element) => element.scrollWidth > element.clientWidth);
    expect(clipped).toBe(true);
  });

  test("works by keyboard: sort, select, page and row actions", async ({ page }) => {
    const example = await openExample(page, "data-table", "Default");

    const sort = example.getByRole("button", { name: "Name" });
    await sort.focus();
    await page.keyboard.press("Enter");
    await expect(example.getByRole("columnheader", { name: "Name" })).toHaveAttribute("aria-sort", "ascending");

    const checkbox = example.locator("tbody").getByRole("checkbox").first();
    await checkbox.focus();
    await page.keyboard.press("Space");
    await expect(example.getByText("1 selected")).toBeVisible();

    const next = example.getByRole("link", { name: "Next page" });
    await next.focus();
    await page.keyboard.press("Enter");
    await expect(example.getByText(/^Page 2 of/)).toBeVisible();

    const action = example
      .locator("tbody")
      .getByRole("button", { name: /Actions for/ })
      .first();
    await action.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: "View" })).toBeVisible();
  });

  test("sorts, filters and pages 10,000 rows within 1 second", async ({ page }) => {
    const example = await openExample(page, "data-table", "Default");
    await expect(example.getByText("10,000 rows")).toBeVisible();
    // The email column is unique, so it shows when the page really changes.
    const firstCell = example.locator("tbody tr").first().locator("td").nth(2);

    const sorted = await timed(
      () => example.getByRole("button", { name: "Name" }).click(),
      () => expect(example.getByRole("columnheader", { name: "Name" })).toHaveAttribute("aria-sort", "ascending"),
    );
    expect(sorted, "sort time in ms").toBeLessThan(SLOW_ACTION_MS);

    const before = await firstCell.textContent();
    const paged = await timed(
      () => example.getByRole("link", { name: "Next page" }).click(),
      () => expect(firstCell).not.toHaveText(before ?? ""),
    );
    expect(paged, "page time in ms").toBeLessThan(SLOW_ACTION_MS);

    const filtered = await timed(
      () => example.getByRole("textbox", { name: "Search" }).fill("user-00042"),
      () => expect(example.getByText(/^1 rows$/)).toBeVisible(),
    );
    expect(filtered, "filter time in ms").toBeLessThan(SLOW_ACTION_MS);
  });

  test("shows distinct loading, empty and error states", async ({ page }) => {
    await page.goto("/components/data-table");
    await expect(page.locator('[data-example="Loading"] [data-widget-state=loading]')).toBeVisible();
    await expect(page.locator('[data-example="Empty"] [data-widget-state=empty]')).toBeVisible();
    await expect(page.locator('[data-example="Error"] [data-widget-state=error]')).toBeVisible();
    await expect(page.locator('[data-example="Error"]').getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test("server mode shows totals from the product", async ({ page }) => {
    const example = await openExample(page, "data-table", "Server mode");
    await expect(example.getByText("12,450 rows")).toBeVisible();
    await example.getByRole("link", { name: "Next page" }).click();
    await expect(example.getByText(/^Page 2 of 498$/)).toBeVisible();
  });
});

test.describe("charts and KPIs @widgets @cross-browser", () => {
  test("reaches chart values by keyboard through View as table", async ({ page }) => {
    const example = await openExample(page, "chart-card", "Line");
    const toggle = example.getByRole("button", { name: "View as table" });
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(example.getByRole("table")).toBeVisible();
    await expect(example.getByRole("cell", { name: "Jan" })).toBeVisible();
  });

  for (const slug of ["chart-card", "kpi-card"]) {
    test(`${slug} shows distinct loading, empty and error states`, async ({ page }) => {
      await page.goto(`/components/${slug}`);
      await expect(page.locator('[data-example="Loading"] [data-widget-state=loading]')).toBeVisible();
      await expect(page.locator('[data-example="Empty"] [data-widget-state=empty]')).toBeVisible();
      await expect(page.locator('[data-example="Error"] [data-widget-state=error]')).toBeVisible();
    });
  }

  test("renders each chart type", async ({ page }) => {
    await page.goto("/components/chart-card");
    for (const title of ["Line", "Area", "Bar", "Donut"]) {
      await expect(page.locator(`[data-example="${title}"] svg.recharts-surface`).first()).toBeVisible();
    }
  });
});

test.describe("locale and time zone @widgets @cross-browser", () => {
  test("formats with the product's locale, with no hydration errors", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(error.message));

    const example = await openExample(page, "kpi-card", "Locale and time zone");
    await expect(example.getByTestId("kpi-value")).toHaveText("1.234.567");
    await expect(example.getByText("31.12.2025")).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(errors.filter((text) => /hydrat|did not match/i.test(text))).toEqual([]);
  });
});
