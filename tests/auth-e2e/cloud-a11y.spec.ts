/**
 * Feature 006's screens meet WCAG 2.2 AA in both modes (task T046, FR-030, SC-008): the accounts list empty and with
 * accounts, each step of the connect sheet, the account sheet with its edit form and disconnect dialog, connection
 * setup, and the account picker.
 */
import { expect, type Page } from "@playwright/test";

import { awsAccount, expectAccessible, ownerWithMember, test } from "./support";

/** Checked once sheets and dialogs have finished animating, so contrast is measured at full opacity. */
async function settled(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))),
  );
}

for (const mode of ["light", "dark"] as const) {
  test(`the cloud account screens meet WCAG 2.2 AA in ${mode} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: mode });
    const { app } = await ownerWithMember(page, `cloud-a11y-${mode}`);
    const account = awsAccount();

    await page.goto("/admin/cloud/accounts");
    await expect(page.getByText("No cloud accounts yet")).toBeVisible();
    await settled(page);
    await expectAccessible(page);

    await page.getByRole("button", { name: "Connect an account" }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByLabel("Name", { exact: true })).toBeVisible();
    await settled(page);
    await expectAccessible(page);
    await sheet.getByLabel("Name", { exact: true }).fill("Prod");
    await sheet.getByLabel("AWS account number (optional)").fill(account);
    await sheet.getByRole("button", { name: "Continue" }).click();
    await expect(sheet.getByText("External ID", { exact: true })).toBeVisible();
    await settled(page);
    await expectAccessible(page);
    await sheet.getByRole("button", { name: "I've created the role" }).click();
    await sheet.getByLabel("Role ARN").fill(`arn:aws:iam::${account}:role/missing-role`);
    await sheet.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(sheet.getByText("AWS refused access to this role")).toBeVisible();
    await settled(page);
    await expectAccessible(page);
    await sheet.getByLabel("Role ARN").fill(`arn:aws:iam::${account}:role/avrik-access`);
    await sheet.getByRole("button", { name: "Connect", exact: true }).click();

    const details = page.getByRole("dialog");
    await expect(details.getByRole("heading", { name: "Prod" })).toBeVisible();
    await settled(page);
    await expectAccessible(page);
    await details.getByRole("button", { name: "Edit" }).click();
    await expect(details.getByLabel("Allowed regions")).toBeVisible();
    await settled(page);
    await expectAccessible(page);
    await details.getByRole("button", { name: "Cancel" }).click();
    await details.getByRole("button", { name: "Disconnect" }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await settled(page);
    await expectAccessible(page);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await page.goto("/admin/cloud/accounts");
    await expect(page.getByRole("row", { name: /Prod/ })).toBeVisible();
    await settled(page);
    await expectAccessible(page);

    await page.goto("/admin/cloud/setup");
    await expect(page.getByRole("button", { name: "Save" })).toBeVisible();
    await settled(page);
    await expectAccessible(page);

    await page.goto(`/demo/${app}/cloud`);
    await expect(page.getByLabel("Cloud account to deploy to").locator("option", { hasText: "Prod" })).toHaveCount(1);
    await settled(page);
    await expectAccessible(page);
  });
}
