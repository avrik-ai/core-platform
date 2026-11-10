/** The four authorization screens meet WCAG 2.2 AA in both modes and under a second brand (004 FR-037, FR-042). */
import { expect } from "@playwright/test";

import { expectAccessible, ownerWithMember, test } from "./support";

const SCREENS = [
  { path: "/admin/security/roles", heading: "Roles" },
  { path: "/admin/security/policies", heading: "Permissions" },
  { path: "/admin/security/simulator", heading: "Policy simulator" },
  { path: "/admin/security/effective", heading: "Effective permissions" },
];

for (const brand of ["default", "beta"] as const) {
  for (const mode of ["light", "dark"] as const) {
    test(`the authorization screens meet WCAG 2.2 AA in ${mode} mode with the ${brand} brand`, async ({
      page,
      context,
      baseURL,
    }) => {
      if (brand === "beta") await context.addCookies([{ name: "auth_brand", value: "beta", url: baseURL ?? "" }]);
      await page.emulateMedia({ colorScheme: mode });
      await ownerWithMember(page, `a11y-${brand}-${mode}`);
      for (const screen of SCREENS) {
        await page.goto(screen.path);
        await expect(page.getByText(screen.heading, { exact: true }).first()).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectAccessible(page);
      }
    });
  }
}

test("a member without the screens' actions gets not found", async ({ page }) => {
  const { memberEmail } = await ownerWithMember(page, "a11y-denied");
  await page.context().clearCookies();
  await page.goto("/sign-in");
  const { signIn } = await import("./support");
  await signIn(page, memberEmail);
  await expect(page).not.toHaveURL(/sign-in/);
  for (const screen of SCREENS) expect((await page.goto(screen.path))?.status()).toBe(404);
});
