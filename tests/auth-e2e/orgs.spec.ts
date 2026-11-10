/** US3 through the screens: choosing and switching orgs, and the no-org screen (FR-011 to FR-013, FR-035). */
import { expect } from "@playwright/test";

import { expectAccessible, joinOrg, signUp, test, uniqueEmail } from "./support";

test("a person in two orgs chooses one, then switches without signing in again @cross-browser", async ({ page }) => {
  const email = uniqueEmail("two-orgs");
  await signUp(page, email);
  const alpha = await joinOrg(email, "Alpha");
  const beta = await joinOrg(email, "Beta");

  await page.goto("/org");
  await expect(page).toHaveURL(/\/choose-org\?callbackURL=%2Forg$/);
  await expect(page.getByRole("heading", { name: "Choose an organization" })).toBeVisible();
  await page.getByRole("button", { name: "Choose Beta" }).click();
  // Back on the page that needed an org.
  await expect(page).toHaveURL(/\/org$/);
  await expect(page.getByTestId("current-org")).toHaveText(beta);

  await page.goto("/choose-org?callbackURL=/org");
  await expect(page.getByText("Current organization")).toBeVisible();
  await page.getByRole("button", { name: "Choose Alpha" }).click();
  await expect(page.getByTestId("current-org")).toHaveText(alpha);
});

test("a person with no org sees only that they need an invitation", async ({ page }) => {
  await signUp(page, uniqueEmail("no-org"));
  await page.goto("/org");
  await expect(page).toHaveURL(/\/no-org$/);
  await expect(page.getByRole("heading", { name: "You need an invitation" })).toBeVisible();
  // The choose-org screen's empty state is the same message.
  await page.goto("/choose-org");
  await expect(page.getByRole("heading", { name: "You need an invitation" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("the choose-org screen shows its loading and error states, and retries", async ({ page }) => {
  const email = uniqueEmail("org-states");
  await signUp(page, email);
  await joinOrg(email, "Gamma");
  await joinOrg(email, "Delta");

  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The first request fails after a pause, so the loading and error states show; the retry goes through.
  let requests = 0;
  await page.route("**/api/auth/core-platform/orgs", async (route) => {
    requests++;
    if (requests === 1) {
      await held;
      await route.fulfill({ status: 500, body: "{}" });
    } else await route.continue();
  });
  await page.goto("/choose-org");
  await expect(page.locator('[data-slot="spinner"]')).toBeVisible();
  release();
  await expect(page.locator('[data-slot="alert"]')).toContainText("couldn't be loaded");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("button", { name: "Choose Gamma" })).toBeVisible();
});

for (const mode of ["light", "dark"] as const) {
  test(`the org screens have no WCAG 2.2 AA violations in ${mode} mode`, async ({ page }) => {
    const email = uniqueEmail(`org-a11y-${mode}`);
    await signUp(page, email);
    await page.emulateMedia({ colorScheme: mode });
    await page.goto("/no-org");
    await page.waitForLoadState("networkidle");
    await expectAccessible(page);
    await joinOrg(email, "Epsilon");
    await joinOrg(email, "Zeta");
    await page.goto("/choose-org");
    await expect(page.getByRole("button", { name: "Choose Zeta" })).toBeVisible();
    await expectAccessible(page);
  });
}
