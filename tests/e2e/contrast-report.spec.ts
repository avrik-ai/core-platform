import { expect, type Page, test } from "@playwright/test";

import { PLAYGROUND_BRANDS } from "./support/catalog";
import { setBrand, setMode, waitForHydration } from "./support/helpers";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
/** Fails contrast on purpose. It's never a playground brand, so the tests apply it to the page themselves. */
const FAILING = "tests/fixtures/brands/failing.css";

/** Runs the CLI against a brand's file and returns the failing pairs for one mode. */
function cliFailures(file: string, mode: "light" | "dark") {
  const result = spawnSync(process.execPath, ["bin/cli.ts", "brand", "check", file], { cwd: root, encoding: "utf8" });
  return [...result.stderr.matchAll(new RegExp(`^error: ${mode}: (\\S+) on (\\S+) is`, "gm"))]
    .map((match) => `${match[1]} on ${match[2]}`)
    .sort();
}

/**
 * Applies the failing brand's tokens before the page's scripts run, as a stylesheet in <head>. Its selectors gain
 * `html` so they outrank the default theme's `:root` and `.dark` wherever they're placed, as the CLI's merge assumes.
 */
async function applyFailingBrand(page: Page) {
  const css = readFileSync(resolve(root, FAILING), "utf8")
    .replaceAll('.dark:root[data-brand="failing"]', "html.dark:root")
    .replaceAll(':root[data-brand="failing"]', "html:root");
  await page.addInitScript((text) => {
    const add = () => {
      const style = document.createElement("style");
      style.textContent = text;
      document.head.append(style);
    };
    if (document.head) add();
    else {
      new MutationObserver((_, observer) => {
        if (!document.head) return;
        observer.disconnect();
        add();
      }).observe(document, { childList: true, subtree: true });
    }
  }, css);
}

async function shownFailures(page: Page) {
  return page
    .getByTestId("contrast-failure")
    .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-pair") as string).sort());
}

test("the default brand reports nothing", async ({ page }) => {
  await page.goto("/");
  await waitForHydration(page);
  await expect(page.getByTestId("contrast-report")).toHaveCount(0);
});

for (const brand of PLAYGROUND_BRANDS) {
  for (const mode of ["light", "dark"] as const) {
    test(`${brand} passes, as the CLI says, in ${mode} mode`, async ({ page, context, baseURL }) => {
      expect(cliFailures(`app/_brands/${brand}.css`, mode)).toEqual([]);
      await setBrand(context, brand, baseURL as string);
      await setMode(page, mode);
      await page.goto("/");
      await waitForHydration(page);
      await expect(page.getByTestId("contrast-report")).toHaveCount(0);
    });
  }
}

for (const mode of ["light", "dark"] as const) {
  test(`a failing brand reports the same pairs as the CLI in ${mode} mode`, async ({ page }) => {
    const expected = cliFailures(FAILING, mode);
    await applyFailingBrand(page);
    await setMode(page, mode);
    await page.goto("/");
    await waitForHydration(page);
    await expect(page.getByTestId("contrast-failure")).toHaveCount(expected.length);
    expect(await shownFailures(page)).toEqual(expected);
  });
}

test("the failing brand fails, so the report is shown working", () => {
  expect(cliFailures(FAILING, "light").length).toBeGreaterThan(0);
});

test("names the failing brand's primary pair", async ({ page }) => {
  await applyFailingBrand(page);
  await setMode(page, "light");
  await page.goto("/");
  await expect(page.locator('[data-pair="primary-foreground on primary"]')).toContainText("3.6");
});

test("the CLI exits 1 for a failing brand", () => {
  expect(() =>
    execFileSync(process.execPath, ["bin/cli.ts", "brand", "check", FAILING], { stdio: "ignore" }),
  ).toThrow();
});
