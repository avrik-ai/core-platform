/**
 * US4 and US5 through the screens (006 tasks T039, T044; quickstart scenarios 14, 16 and 17): sharing an account with
 * the whole org, allowed regions, disconnecting with the name confirmed, reconnecting with a new external ID, and
 * connection setup.
 */
import { expect } from "@playwright/test";

import { assignRole, awsAccount, connectThroughScreen, createApp, ownerWithMember, test } from "./support";

test("a cloud admin shares, limits, disconnects and reconnects an account", async ({ page }) => {
  const { org, ownerEmail } = await ownerWithMember(page, "cloud-manage");
  const marketing = await createApp(org, "Marketing");
  // Created in SQL, so a role change refreshes the org's authorization data, as creating it in the console does.
  await assignRole(org, ownerEmail, "demo:viewer", marketing);
  const account = awsAccount();
  await connectThroughScreen(page, { name: "Prod", account, apps: ["Sales"] });
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: "Prod" })).toBeVisible();

  // From Sales to the whole org, with allowed regions.
  await sheet.getByRole("button", { name: "Edit" }).click();
  await sheet.getByLabel("The whole org").check();
  await sheet.getByLabel("Allowed regions").fill("eu-west-1, eu-central-1");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet.getByText("Whole org")).toBeVisible();
  await expect(sheet.getByText("eu-central-1, eu-west-1")).toBeVisible();
  await page.goto(`/demo/${marketing}/cloud`);
  await expect(page.getByLabel("Cloud account to deploy to").locator("option", { hasText: "Prod" })).toHaveCount(1);

  // Disconnecting needs the name, and says what it doesn't stop.
  await page.goto("/admin/cloud/accounts");
  await page.getByRole("button", { name: "Prod" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByText(/Access they already have lasts until it expires/)).toBeVisible();
  await expect(confirm.getByRole("button", { name: "Disconnect" })).toBeDisabled();
  await confirm.getByLabel("Account name").fill("Prod");
  await confirm.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByRole("dialog").getByText("Disconnected", { exact: true }).first()).toBeVisible();
  await page.goto(`/demo/${marketing}/cloud`);
  await expect(page.getByText("No cloud accounts are available in this App.")).toBeVisible();

  // Reconnecting goes through setup again, with a new external ID.
  await page.goto("/admin/cloud/accounts");
  await page.getByRole("button", { name: "Prod" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Reconnect" }).click();
  const reconnect = page.getByRole("dialog");
  await expect(reconnect.getByLabel("Name", { exact: true })).toHaveValue("Prod");
  await reconnect.getByRole("button", { name: "Continue" }).click();
  await expect(reconnect.getByText("External ID", { exact: true })).toBeVisible();
  await reconnect.getByRole("button", { name: "I've created the role" }).click();
  await reconnect.getByLabel("Role ARN").fill(`arn:aws:iam::${account}:role/avrik-access`);
  await reconnect.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByRole("dialog").getByText("Connected", { exact: true }).first()).toBeVisible();
});

test("connection setup changes what new templates grant", async ({ page }) => {
  await ownerWithMember(page, "cloud-setup");
  await page.goto("/admin/cloud/setup");
  await expect(page.getByText("Demo: Deploy CloudFormation stacks")).toBeVisible();
  await page.getByLabel("Default region").fill("eu-west-1");
  await page.getByLabel("Demo", { exact: true }).uncheck();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved. New connections use these settings.")).toBeVisible();
  await expect(page.getByText("Demo: Deploy CloudFormation stacks")).toHaveCount(0);

  await page.goto("/admin/cloud/accounts");
  await page.getByRole("button", { name: "Connect an account" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Name", { exact: true }).fill("Dev");
  await sheet.getByRole("button", { name: "Continue" }).click();
  await expect(sheet.getByText("Check this role's permissions")).toBeVisible();
  await expect(sheet.getByText("Demo: Deploy CloudFormation stacks")).toHaveCount(0);
});
