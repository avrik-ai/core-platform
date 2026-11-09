import { expect, test } from "@playwright/test";

import { SAMPLE_BRANDS } from "./support/catalog";
import { setBrand, setMode, waitForHydration } from "./support/helpers";
import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";

/** Runs the CLI against a sample brand's file and returns the failing pairs for one mode. */
function cliFailures(brand: string, mode: "light" | "dark") {
  const root = resolve(import.meta.dirname, "../..");
  const result = spawnSync(process.execPath, ["bin/cli.ts", "brand", "check", `app/_brands/${brand}.css`], {
    cwd: root,
    encoding: "utf8",
  });
  return [...result.stderr.matchAll(new RegExp(`^error: ${mode}: (\\S+) on (\\S+) is`, "gm"))]
    .map((match) => `${match[1]} on ${match[2]}`)
    .sort();
}

test("the default brand reports nothing", async ({ page }) => {
  await page.goto("/");
  await waitForHydration(page);
  await expect(page.getByTestId("contrast-report")).toHaveCount(0);
});

for (const brand of SAMPLE_BRANDS) {
  for (const mode of ["light", "dark"] as const) {
    test(`${brand} reports the same failing pairs as the CLI in ${mode} mode`, async ({ page, context, baseURL }) => {
      await setBrand(context, brand, baseURL as string);
      await setMode(page, mode);
      await page.goto("/");
      await waitForHydration(page);

      const expected = cliFailures(brand, mode);
      const items = page.getByTestId("contrast-failure");
      await expect(items).toHaveCount(expected.length);
      const shown = await items.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("data-pair") as string).sort(),
      );
      expect(shown).toEqual(expected);
    });
  }
}

test("at least one sample brand fails, so the report is shown working", () => {
  expect(cliFailures("tangerine", "light").length).toBeGreaterThan(0);
});

test("names Tangerine's primary pair", async ({ page, context, baseURL }) => {
  await setBrand(context, "tangerine", baseURL as string);
  await setMode(page, "light");
  await page.goto("/");
  await expect(page.locator('[data-pair="primary-foreground on primary"]')).toContainText("3.6");
});

test("the CLI exits 1 for a failing brand", () => {
  expect(() =>
    execFileSync(process.execPath, ["bin/cli.ts", "brand", "check", "app/_brands/tangerine.css"], { stdio: "ignore" }),
  ).toThrow();
});
