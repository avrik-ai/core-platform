/**
 * US4 through the screens (005 task T040, quickstart scenarios 10 and 11): a team, its members and a role in one App,
 * with access following each change; a team the identity provider manages keeps its membership read-only.
 */
import { expect } from "@playwright/test";

import { ownerWithMember, sql, test } from "./support";

test("an Org Owner builds a team, gives it a role, and changes its members @cross-browser", async ({ page }) => {
  const { org, memberEmail } = await ownerWithMember(page, "teams");
  await page.goto("/admin/org/teams");
  await page.getByRole("button", { name: "New team" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Analysts");
  await dialog.getByRole("button", { name: "Create team" }).click();

  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("No members yet.")).toBeVisible();
  await sheet.getByLabel("Add a member").fill(memberEmail.slice(0, 12));
  const option = sheet.getByLabel("Member to add").locator("option", { hasText: memberEmail.toLowerCase() });
  await expect(option).toHaveCount(1);
  await sheet.getByLabel("Member to add").selectOption({ label: (await option.textContent()) ?? "" });
  await sheet.getByRole("button", { name: "Add", exact: true }).click();
  await expect(sheet.getByText(memberEmail.toLowerCase())).toBeVisible();

  await sheet.getByRole("button", { name: "Add a role" }).click();
  await sheet.getByLabel("Role", { exact: true }).selectOption({ label: "Demo Viewer" });
  await sheet.getByLabel("Where", { exact: true }).selectOption({ label: "App Sales" });
  await sheet.getByRole("button", { name: "Give these roles" }).click();
  await expect(sheet.getByText("Demo Viewer · App Sales")).toBeVisible();

  const [count] = await sql<{ n: number }>(
    `select count(*)::int as n from core_platform.role_assignments a
     join core_platform.teams t on t.id = a.team_id where t.org_id = $1 and t.name = 'Analysts'`,
    [org],
  );
  expect(count?.n).toBe(1);

  await sheet
    .getByRole("button", { name: /Remove .* from the team/ })
    .first()
    .click();
  await expect(sheet.getByText("No members yet.")).toBeVisible();
});
