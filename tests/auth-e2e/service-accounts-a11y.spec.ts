/**
 * Feature 008's service account screen meets WCAG 2.2 AA in both modes (task T028, FR-038): the empty list, the create
 * sheet, the service account sheet's three tabs with the show-once panel, the key, rotate, revoke, role and remove
 * dialogs, and the list with service accounts.
 */
import { expect, type Page } from "@playwright/test";

import { expectAccessible, ownerWithMember, seedServiceAccounts, test } from "./support";

/** Checked once sheets and dialogs have finished animating, so contrast is measured at full opacity. */
async function settled(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))),
  );
}

async function check(page: Page) {
  await settled(page);
  await expectAccessible(page);
}

for (const mode of ["light", "dark"] as const) {
  test(`the service account screen meets WCAG 2.2 AA in ${mode} mode`, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.emulateMedia({ colorScheme: mode });
    const { org, app } = await ownerWithMember(page, `sa-a11y-${mode}`);

    await page.goto("/admin/service-accounts");
    await expect(page.getByText("No service accounts yet")).toBeVisible();
    await check(page);

    await page.getByRole("button", { name: "Create a service account" }).click();
    const create = page.getByRole("dialog", { name: "New service account" });
    await expect(create.getByLabel("Belongs to")).toBeVisible();
    await check(page);
    await create.getByLabel("Name").fill("Release pipeline");
    await create.getByRole("button", { name: "Create", exact: true }).click();

    const sheet = page.getByRole("dialog", { name: "Release pipeline" });
    await expect(sheet.getByText("No keys yet")).toBeVisible();
    await check(page);

    await sheet.getByRole("button", { name: "Create key" }).click();
    const newKey = page.getByRole("dialog", { name: /New key for/ });
    await expect(newKey.getByLabel("Expires in")).toBeVisible();
    await check(page);
    await newKey.getByLabel("Name").fill("Deploys");
    await newKey.getByRole("button", { name: "Create key" }).click();
    await expect(page.getByTestId("new-key")).toBeVisible();
    await page.getByTestId("new-key").getByRole("button", { name: "Copy the key" }).click();
    await expect(page.getByRole("button", { name: "Copied the key" })).toBeVisible();
    await check(page);

    await sheet.getByRole("button", { name: "Actions for Deploys" }).click();
    await page.getByRole("menuitem", { name: "Rotate" }).click();
    await expect(page.getByRole("dialog", { name: "Rotate Deploys?" })).toBeVisible();
    await check(page);
    await page.getByRole("dialog", { name: "Rotate Deploys?" }).getByRole("button", { name: "Rotate key" }).click();
    await expect(sheet.getByRole("row", { name: /Rotated, still working/ })).toBeVisible();
    await check(page);

    await sheet
      .getByRole("row", { name: /Rotated, still working/ })
      .getByRole("button")
      .click();
    await page.getByRole("menuitem", { name: "Revoke" }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await check(page);
    await page.getByRole("alertdialog").getByRole("button", { name: "Revoke key" }).click();
    await expect(sheet.getByRole("row", { name: /Revoked/ })).toBeVisible();
    await check(page);

    await sheet.getByRole("tab", { name: "Roles" }).click();
    await expect(sheet.getByText("No roles yet")).toBeVisible();
    await check(page);
    await sheet.getByRole("button", { name: "Give a role" }).click();
    const assign = page.getByRole("dialog", { name: "Give Release pipeline a role" });
    await expect(assign.getByLabel("Role")).toBeVisible();
    await check(page);
    await assign.getByLabel("Role").selectOption({ label: "Auditor" });
    await assign.getByRole("button", { name: "Assign" }).click();
    await expect(sheet.getByRole("list", { name: "Roles of Release pipeline" })).toContainText("Auditor");
    await check(page);

    await sheet.getByRole("tab", { name: "Details" }).click();
    await expect(sheet.getByLabel("Description")).toBeVisible();
    await check(page);
    await sheet.getByRole("button", { name: "Remove service account" }).click();
    await expect(page.getByRole("alertdialog")).toContainText("revokes 1 key");
    await check(page);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await seedServiceAccounts(org, app);
    await page.reload();
    await expect(page.getByRole("row", { name: /Sales agent/ })).toBeVisible();
    await check(page);
  });
}
