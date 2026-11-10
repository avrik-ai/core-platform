/** Every authentication screen meets WCAG 2.2 AA in both modes and under a second brand (FR-030, FR-035). */
import { expect } from "@playwright/test";

import { expectAccessible, joinOrg, signUp, test, uniqueEmail } from "./support";

const SIGNED_OUT = ["/sign-in", "/sign-up", "/verify-email", "/forgot-password", "/reset-password?token=x"];

for (const brand of ["default", "beta"] as const) {
  for (const mode of ["light", "dark"] as const) {
    test(`all 7 screens meet WCAG 2.2 AA in ${mode} mode with the ${brand} brand`, async ({
      page,
      context,
      baseURL,
    }) => {
      if (brand === "beta") await context.addCookies([{ name: "auth_brand", value: "beta", url: baseURL ?? "" }]);
      await page.emulateMedia({ colorScheme: mode });
      for (const path of SIGNED_OUT) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        if (brand === "beta") await expect(page.locator("html")).toHaveAttribute("data-brand", "beta");
        await expectAccessible(page);
      }
      // The two screens for signed-in people.
      const email = uniqueEmail(`a11y-${brand}-${mode}`);
      await signUp(page, email);
      await page.goto("/no-org");
      await expect(page.getByRole("heading", { name: "You need an invitation" })).toBeVisible();
      await expectAccessible(page);
      await joinOrg(email, "First");
      await joinOrg(email, "Second");
      await page.goto("/choose-org");
      await expect(page.getByRole("button", { name: "Choose Second" })).toBeVisible();
      await expectAccessible(page);
    });
  }
}
