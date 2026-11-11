/**
 * Feature 005's screens meet WCAG 2.2 AA in both modes (task T067, FR-030, SC-008): every admin and Settings screen,
 * both switchers open, and the "no access yet" page.
 */
import { expect } from "@playwright/test";

import { chooseOrg, expectAccessible, ownerWithMember, signIn, test } from "./support";

const SCREENS = [
  { path: "/admin/org/users", ready: "Invite people" },
  { path: "/admin/org/teams", ready: "New team" },
  { path: "/admin/org/apps", ready: "New App" },
  { path: "/admin/general", ready: "Save changes" },
  { path: "/settings/profile", ready: "Save profile" },
  { path: "/settings/preferences", ready: "Save preferences" },
  { path: "/settings/security", ready: "Change password" },
  { path: "/settings/tokens", ready: "New token" },
  { path: "/orgs/new", ready: "Create organization" },
];

for (const mode of ["light", "dark"] as const) {
  test(`the directory screens meet WCAG 2.2 AA in ${mode} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: mode });
    const { app, orgName, memberEmail } = await ownerWithMember(page, `dir-a11y-${mode}`);
    for (const screen of [...SCREENS, { path: `/demo/${app}/settings`, ready: "Save changes" }]) {
      await page.goto(screen.path);
      await expect(page.getByRole("button", { name: screen.ready }).first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectAccessible(page);
    }
    for (const tab of ["Members", "Modules", "Demo"]) {
      await page.getByRole("tab", { name: tab }).click();
      await page.waitForLoadState("networkidle");
      // Checked once switches and tab panels finish animating, so contrast is measured at full opacity under load.
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))),
      );
      await expectAccessible(page);
    }
    for (const path of ["/settings/access", "/settings/organization"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expectAccessible(page);
    }
    for (const switcher of [/^Organization:/, /^App:/]) {
      await page.getByRole("button", { name: switcher }).click();
      await expect(page.getByRole("option").first()).toBeVisible();
      // Checked once the popover has faded in, so contrast is measured at full opacity.
      await page
        .getByRole("dialog")
        .evaluate((element) =>
          Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)),
        );
      await expectAccessible(page);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }

    await page.context().clearCookies();
    await page.goto("/sign-in");
    await signIn(page, memberEmail);
    await expect(page).not.toHaveURL(/sign-in/);
    await chooseOrg(page, orgName);
    await page.goto("/");
    await expect(page.getByText("You don't have access yet")).toBeVisible();
    await expectAccessible(page);
  });
}
