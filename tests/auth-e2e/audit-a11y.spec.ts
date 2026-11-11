/**
 * Feature 008's audit log screen meets WCAG 2.2 AA in both modes (task T040, FR-039): the list with its filter bar, the
 * date range picker, a decision's sheet with its reasons, a list page's sheet with its items, an admin change's sheet,
 * the export, and the App-level reader's note.
 */
import { expect, type Page } from "@playwright/test";

import { assignRole, expectAccessible, ownerWithMember, seedAuditActivity, switchTo, test } from "./support";

/** Checked once sheets and popovers have finished animating, so contrast is measured at full opacity. */
async function check(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))),
  );
  await expectAccessible(page);
}

for (const mode of ["light", "dark"] as const) {
  test(`the audit log meets WCAG 2.2 AA in ${mode} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: mode });
    const { org, app, orgName, memberEmail } = await ownerWithMember(page, `audit-a11y-${mode}`);
    await seedAuditActivity(org, app);

    await page.goto("/admin/audit");
    await expect(page.getByRole("row", { name: /Launch team/ })).toBeVisible();
    await check(page);

    await page.getByRole("group", { name: "Dates" }).getByRole("button").click();
    await expect(page.getByRole("button", { name: "Last 30 days" })).toBeVisible();
    await check(page);
    await page.getByRole("button", { name: "Last 30 days" }).click();
    await expect(page).toHaveURL(/from=/);

    await page
      .getByRole("row", { name: /demo:project:delete/ })
      .getByRole("button", { name: "View" })
      .click();
    await expect(page.getByRole("dialog", { name: "Delete projects" }).getByRole("table")).toBeVisible();
    await check(page);
    await page.keyboard.press("Escape");

    await page.getByRole("row", { name: /=1\+1/ }).getByRole("button", { name: "View" }).click();
    await expect(page.getByRole("dialog").getByText("2 items on this page")).toBeVisible();
    await check(page);
    await page.keyboard.press("Escape");

    await page
      .getByRole("row", { name: /Launch team/ })
      .getByRole("button", { name: "View" })
      .click();
    await expect(page.getByRole("dialog").getByText("Before")).toBeVisible();
    await check(page);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    const exporting = page.waitForEvent("download");
    await page.getByRole("button", { name: /^Export/ }).click();
    await exporting;
    await expect(page.getByText(/^Downloaded \d+ records?\.$/)).toBeVisible();
    await check(page);

    await assignRole(org, memberEmail, "platform:app-admin", app);
    await switchTo(page, memberEmail, orgName);
    await page.goto("/admin/audit");
    await expect(page.getByText("Showing records for: Sales")).toBeVisible();
    await check(page);
  });
}
