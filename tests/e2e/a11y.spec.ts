import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { catalog, REFERENCE_SCREENS } from "./support/catalog";
import { setMode, waitForHydration } from "./support/helpers";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const paths = [
  ...catalog.map((entry) => ({ name: entry.slug, path: `/components/${entry.slug}` })),
  ...REFERENCE_SCREENS.map((screen) => ({ name: screen.id, path: screen.path })),
  { name: "screens", path: "/screens" },
];

for (const { name, path } of paths) {
  for (const mode of ["light", "dark"] as const) {
    test(`${name} has no WCAG 2.2 AA violations in ${mode} mode`, async ({ page }) => {
      await setMode(page, mode);
      await page.goto(path);
      await waitForHydration(page);
      const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
      const summary = violations.map((violation) => ({
        rule: violation.id,
        targets: violation.nodes.slice(0, 5).map((node) => node.target.join(" ")),
      }));
      expect(summary).toEqual([]);
    });
  }
}

test.describe("keyboard focus is visible", () => {
  for (const mode of ["light", "dark"] as const) {
    for (const [slug, selector] of [
      ["button", '[data-example="Default"] [data-slot=button]'],
      ["input", '[data-example="Default"] [data-slot=input]'],
      ["checkbox", '[data-example="Default"] [data-slot=checkbox]'],
    ] as const) {
      test(`${slug} shows focus in ${mode} mode`, async ({ page }) => {
        await setMode(page, mode);
        await page.goto(`/components/${slug}`);
        await waitForHydration(page);
        const control = page.locator(selector).first();
        const read = () =>
          control.evaluate((element) => {
            const style = getComputedStyle(element);
            return `${style.outlineStyle} ${style.outlineWidth} ${style.boxShadow} ${style.borderColor}`;
          });
        const before = await read();
        // Tab until the control has focus, so :focus-visible applies as it would for a keyboard user.
        for (let step = 0; step < 80; step++) {
          await page.keyboard.press("Tab");
          if (await control.evaluate((element) => element === document.activeElement)) break;
        }
        await expect(control).toBeFocused();
        expect(await read()).not.toBe(before);
      });
    }
  }
});
