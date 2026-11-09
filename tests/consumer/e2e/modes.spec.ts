import { expect, test } from "@playwright/test";

type Mode = "light" | "dark";

for (const mode of ["light", "dark"] as Mode[]) {
  test.describe(`system setting: ${mode}`, () => {
    test.use({ colorScheme: mode });

    test("follows the system setting with no wrong-mode flash", async ({ page }) => {
      // Record the mode at the moment the first content element is inserted, before it can paint.
      await page.addInitScript(() => {
        const record = () => {
          if (document.querySelector("main")) {
            (window as unknown as { modeAtFirstContent: string }).modeAtFirstContent =
              document.documentElement.className;
            observer.disconnect();
          }
        };
        const observer = new MutationObserver(record);
        observer.observe(document, { childList: true, subtree: true });
      });

      await page.goto("/");
      await expect(page.getByTestId("primary-action")).toBeVisible();

      const atFirstContent = await page.evaluate(
        () => (window as unknown as { modeAtFirstContent?: string }).modeAtFirstContent,
      );
      expect(atFirstContent).toContain(mode);
      await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${mode}\\b`));
    });

    test("renders styled components", async ({ page }) => {
      await page.goto("/");
      const button = page.getByTestId("primary-action");
      const styles = await button.evaluate((element) => {
        const computed = getComputedStyle(element);
        return { background: computed.backgroundColor, height: element.getBoundingClientRect().height };
      });
      expect(styles.background).not.toBe("rgba(0, 0, 0, 0)");
      expect(styles.height).toBe(32);
    });

    test("shows a tooltip", async ({ page }) => {
      await page.goto("/");
      await page.getByTestId("tooltip-trigger").hover();
      await expect(page.getByRole("tooltip")).toContainText("Tooltip content");
    });
  });
}
