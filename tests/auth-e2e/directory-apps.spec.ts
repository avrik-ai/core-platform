/**
 * US2 through the screens (005 task T026, quickstart scenarios 6 to 8): an Org Owner creates an App with Demo
 * preselected; its App Admin adds a team with Demo Editor from the Members tab; removing the App makes its pages not
 * found.
 */
import { expect } from "@playwright/test";

import { assignRole, chooseOrg, ownerWithMember, signIn, sql, test } from "./support";

test("an Org Owner creates an App, its App Admin staffs it, and removing it hides it @cross-browser", async ({
  page,
}) => {
  const { org, orgName, memberEmail } = await ownerWithMember(page, "apps");

  await page.goto("/admin/org/apps");
  await page.getByRole("button", { name: "New App" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Research");
  await expect(dialog.getByLabel("Address", { exact: true })).toHaveValue("research");
  await expect(dialog.getByLabel("Demo")).toBeChecked();
  await expect(dialog.getByLabel("Paid")).toBeDisabled();
  await dialog.getByRole("button", { name: "Create App" }).click();
  await expect(page).toHaveURL(/\/demo\/[0-9a-f-]+\/settings$/);
  const appId = new URL(page.url()).pathname.split("/")[2] ?? "";
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Research");

  // A team, and the member as this App's App Admin. App Admins grant only what they hold themselves (004 FR-021a), so
  // the member is a Demo Editor here too.
  await sql("insert into core_platform.teams (id, org_id, name) values (gen_random_uuid(), $1, 'Analysts')", [org]);
  await assignRole(org, memberEmail, "platform:app-admin", appId);
  await assignRole(org, memberEmail, "demo:editor", appId);
  await page.context().clearCookies();
  await page.goto("/sign-in");
  await signIn(page, memberEmail);
  await expect(page).not.toHaveURL(/sign-in/);
  await chooseOrg(page, orgName);

  await page.goto(`/demo/${appId}/settings`);
  await page.getByRole("tab", { name: "Members" }).click();
  await page.getByRole("button", { name: "Add to this App" }).click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Find a person, team or service account").fill("Analysts");
  await expect(add.getByLabel("Who", { exact: true }).locator("option", { hasText: "Team: Analysts" })).toHaveCount(1);
  await add.getByLabel("Who", { exact: true }).selectOption({ label: "Team: Analysts" });
  await add.getByLabel("Role", { exact: true }).selectOption({ label: "Demo Editor" });
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("row", { name: /Analysts/ }).getByText("Demo Editor")).toBeVisible();

  // The App Admin can't open another App's settings.
  const other = await sql<{ id: string }>("select id from core_platform.apps where org_id = $1 and name = 'Sales'", [
    org,
  ]);
  expect((await page.goto(`/demo/${other[0]?.id}/settings`))?.status()).toBe(404);

  // Removing the App.
  await page.goto(`/demo/${appId}/settings`);
  await page.getByRole("button", { name: "Remove App" }).click();
  await page.getByRole("alertdialog").getByLabel("App name").fill("Research");
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(page).toHaveURL(/\/admin\/org\/apps/);
  expect((await page.goto(`/demo/${appId}/settings`))?.status()).toBe(404);
});
