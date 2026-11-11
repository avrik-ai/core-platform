/**
 * US3 through the screens (005 task T034, quickstart scenarios 9 and 18, SC-005): switching App and org from the
 * header, landing on the last App used, "no access yet", and the notices when an App or org stops being reachable.
 */
import { expect } from "@playwright/test";

import { chooseOrg, createApp, expectWithin, joinOrg, ownerWithMember, signIn, sql, test } from "./support";

test("switches App and org from any page, and lands on the App used last @cross-browser", async ({ page }) => {
  const { org, app, ownerEmail } = await ownerWithMember(page, "switch");
  const ops = await createApp(org, "Ops");
  const otherName = `Other switch ${Date.now()}`;
  await joinOrg(ownerEmail, otherName);

  await page.goto(`/demo/${app}`);
  await expect(page).toHaveURL(new RegExp(`/demo/${app}/projects`));
  let started = Date.now();
  await page.getByRole("button", { name: /^App:/ }).click();
  await page.getByRole("option", { name: "Ops" }).press("Enter");
  await expect(page).toHaveURL(new RegExp(`/demo/${ops}/projects`));
  expectWithin("SC-005 App switch", started, 2000);

  started = Date.now();
  await page.getByRole("button", { name: /^Organization:/ }).click();
  await page.getByRole("option", { name: otherName }).click();
  await expect(page.getByRole("button", { name: /^Organization:/ })).toContainText(otherName);
  expectWithin("SC-005 org switch", started, 2000);
  await expect(page.getByTestId("home-app")).toHaveCount(0);

  // Back in the first org after signing in again, home offers the App used last.
  await page.context().clearCookies();
  await page.goto("/sign-in");
  await signIn(page, ownerEmail);
  await expect(page).not.toHaveURL(/sign-in/);
  const orgName =
    (await sql<{ name: string }>("select name from core_platform.orgs where id = $1", [org]))[0]?.name ?? "";
  await chooseOrg(page, orgName);
  await page.goto("/");
  await expect(page.getByTestId("home-app")).toHaveAttribute("href", `/demo/${ops}`);
});

test("a member with no roles sees who can give access, and unreachable Apps and orgs explain themselves", async ({
  page,
}) => {
  const { org, app, orgName, memberEmail } = await ownerWithMember(page, "noaccess");
  await page.context().clearCookies();
  await page.goto("/sign-in");
  await signIn(page, memberEmail);
  await expect(page).not.toHaveURL(/sign-in/);
  await chooseOrg(page, orgName);
  await page.goto("/");
  await expect(page.getByText("You don't have access yet")).toBeVisible();
  await expect(page.getByRole("list", { name: "Admins who can give you access" }).getByRole("listitem")).toHaveCount(1);

  // An App they can't reach sends them home with a notice, the same as one that doesn't exist.
  await page.goto(`/demo/${app}`);
  await expect(page).toHaveURL(/\/\?notice=app-unavailable/);
  await expect(page.getByTestId("notice")).toBeVisible();
  await page.goto("/demo/00000000-0000-7000-8000-000000000000");
  await expect(page).toHaveURL(/\/\?notice=app-unavailable/);

  // Removed from the org: the next page says so.
  await sql(
    `delete from core_platform.org_members where org_id = $1
     and user_id = (select id from core_platform.users where email = $2)`,
    [org, memberEmail.toLowerCase()],
  );
  await page.goto("/org");
  await expect(page).toHaveURL(/notice=org-unavailable/);
  await expect(page.getByText("You no longer have access to that organization")).toBeVisible();
});
