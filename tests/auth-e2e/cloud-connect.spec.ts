/**
 * US1 through the screens (006 task T018, quickstart scenarios 1 to 3): a cloud admin connects an AWS account in three
 * steps; a role AWS refuses shows what to check; the same account can't be connected twice; members without cloud
 * permission get the not-found state.
 */
import { expect } from "@playwright/test";

import { awsAccount, chooseOrg, connectThroughScreen, expectWithin, ownerWithMember, signIn, test } from "./support";

test("a cloud admin connects an AWS account, and refusals say what to check @cross-browser", async ({ page }) => {
  const { orgName, memberEmail } = await ownerWithMember(page, "cloud-connect");
  const account = awsAccount();

  const started = Date.now();
  await connectThroughScreen(page, { name: "Prod", account, apps: ["Sales"] });
  const details = page.getByRole("dialog");
  await expect(details.getByRole("heading", { name: "Prod" })).toBeVisible();
  await expect(details.getByText(`AWS account ${account}`)).toBeVisible();
  expectWithin("SC-001 connect", started, 300_000);
  await expect(details.getByText("Connected", { exact: true }).first()).toBeVisible();
  await expect(details.getByText("Simulated", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const row = page.getByRole("row", { name: /Prod/ });
  await expect(row.getByText(account)).toBeVisible();
  await expect(row.getByText("Sales")).toBeVisible();

  // A role AWS refuses: the three causes it doesn't tell apart.
  const other = awsAccount();
  await connectThroughScreen(page, { name: "Broken", account: other, role: "missing-role" });
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("AWS refused access to this role")).toBeVisible();
  await expect(sheet.getByText(/requires this connection's external ID/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("row", { name: /Broken/ }).getByText("Pending")).toBeVisible();

  // The same AWS account again.
  await connectThroughScreen(page, { name: "Prod again", account });
  await expect(page.getByRole("dialog").getByText(/already connected in this org as Prod/)).toBeVisible();
  await page.keyboard.press("Escape");

  // A member without cloud account permission.
  await page.context().clearCookies();
  await page.goto("/sign-in");
  await signIn(page, memberEmail);
  await expect(page).not.toHaveURL(/sign-in/);
  await chooseOrg(page, orgName);
  await page.goto("/admin/cloud/accounts");
  await expect(page.getByText("You don't have access to cloud accounts in this org.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect an account" })).toHaveCount(0);
});
