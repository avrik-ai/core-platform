/**
 * US2 through the screens (006 task T025, quickstart scenarios 6 to 8): a role removed in AWS shows as an error when
 * tested, with one email to cloud admins; fixing it shows the account connected again with one more email; missing
 * permissions are warnings under their module; App Admins see their App's accounts read-only.
 */
import { expect } from "@playwright/test";

import {
  assignRole,
  awsAccount,
  chooseOrg,
  connectThroughScreen,
  mailCount,
  ownerWithMember,
  signIn,
  simulateRole,
  test,
} from "./support";

test("testing shows failures and recovery, with one email each, and warnings by module", async ({ page }) => {
  const { org, app, orgName, ownerEmail, memberEmail } = await ownerWithMember(page, "cloud-status");
  const account = awsAccount();
  await connectThroughScreen(page, { name: "Prod", account, apps: ["Sales"] });
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: "Prod" })).toBeVisible();

  const mails = mailCount(ownerEmail);
  await simulateRole(page, `arn:aws:iam::${account}:role/avrik-access`, { kind: "refused" });
  await sheet.getByRole("button", { name: "Test now" }).click();
  await expect(sheet.getByText("Error", { exact: true }).first()).toBeVisible();
  await expect(sheet.getByText(/Failing since/)).toBeVisible();
  await expect.poll(() => mailCount(ownerEmail)).toBe(mails + 1);

  await simulateRole(page, `arn:aws:iam::${account}:role/avrik-access`, { kind: "ok" });
  await sheet.getByRole("button", { name: "Test now" }).click();
  await expect(sheet.getByText("Connected", { exact: true }).first()).toBeVisible();
  await expect.poll(() => mailCount(ownerEmail)).toBe(mails + 2);

  await simulateRole(page, `arn:aws:iam::${account}:role/avrik-access`, {
    kind: "ok",
    missing: ["cloudformation:CreateStack"],
  });
  await sheet.getByRole("button", { name: "Test now" }).click();
  await expect(sheet.getByText("Reached the account, with warnings").first()).toBeVisible();
  await expect(sheet.getByText("The role doesn't allow cloudformation:CreateStack.")).toBeVisible();
  await expect(sheet.getByText("Demo", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  // An App Admin of Sales sees the account, read-only.
  await assignRole(org, memberEmail, "platform:app-admin", app);
  await page.context().clearCookies();
  await page.goto("/sign-in");
  await signIn(page, memberEmail);
  await expect(page).not.toHaveURL(/sign-in/);
  await chooseOrg(page, orgName);
  await page.goto("/admin/cloud/accounts");
  await page.getByRole("button", { name: "Prod" }).click();
  const readOnly = page.getByRole("dialog");
  await expect(readOnly.getByRole("heading", { name: "Prod" })).toBeVisible();
  await expect(readOnly.getByText("Latest check")).toBeVisible();
  await expect(readOnly.getByRole("button", { name: "Test now" })).toHaveCount(0);
  await expect(readOnly.getByRole("button", { name: "Disconnect" })).toHaveCount(0);
  await expect(readOnly.getByText("External ID")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Connect an account" })).toHaveCount(0);
});
