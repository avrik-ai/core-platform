/**
 * US3 through the screens (006 task T033, quickstart scenarios 10 and 11): a Demo Editor with no cloud account
 * permission picks an account available in their App and gets access that expires within 15 minutes, without seeing
 * any credential; in another App the picker is empty.
 */
import { expect } from "@playwright/test";

import {
  assignRole,
  awsAccount,
  chooseOrg,
  connectThroughScreen,
  createApp,
  ownerWithMember,
  signIn,
  test,
} from "./support";

test("a product's user deploys to an account available in their App, and sees nothing elsewhere", async ({ page }) => {
  const { org, app, orgName, memberEmail } = await ownerWithMember(page, "cloud-use");
  const marketing = await createApp(org, "Marketing");
  const account = awsAccount();
  await connectThroughScreen(page, { name: "Prod", account, apps: ["Sales"] });
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Prod" })).toBeVisible();

  await assignRole(org, memberEmail, "demo:editor", app);
  await assignRole(org, memberEmail, "demo:editor", marketing);
  await page.context().clearCookies();
  await page.goto("/sign-in");
  await signIn(page, memberEmail);
  await expect(page).not.toHaveURL(/sign-in/);
  await chooseOrg(page, orgName);

  const responses: string[] = [];
  page.on("response", async (response) => {
    if (response.url().includes("/api/")) responses.push(await response.text().catch(() => ""));
  });
  await page.goto(`/demo/${app}/cloud`);
  const picker = page.getByLabel("Cloud account to deploy to");
  await expect(picker.locator("option", { hasText: `Prod (AWS ${account})` })).toHaveCount(1);
  await picker.selectOption({ label: `Prod (AWS ${account}) — simulated` });
  await page.getByRole("button", { name: "Request access" }).click();
  const status = page.getByRole("status");
  await expect(status).toContainText(`Access to AWS account ${account} expires at`);
  const expires = new Date((await status.textContent())?.match(/expires at (\S+)\./)?.[1] ?? "").getTime();
  expect(expires - Date.now()).toBeLessThanOrEqual(15 * 60_000);
  expect(responses.join("\n")).not.toMatch(/simulated-secret|simulated-session/);

  await page.goto(`/demo/${marketing}/cloud`);
  await expect(page.getByText("No cloud accounts are available in this App.")).toBeVisible();
});
