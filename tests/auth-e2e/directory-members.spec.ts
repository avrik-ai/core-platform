/**
 * US1 through the screens (005 task T016, quickstart scenarios 1 to 5, SC-001): an Org Owner invites a new address with
 * a role in one App, the person creates their account from the link and accepts, and reaches only that App; the
 * no-roles warning; suspending a member.
 */
import { expect } from "@playwright/test";

import { expectWithin, linkFromMail, mailCount, ownerWithMember, PASSWORD, sql, test, uniqueEmail } from "./support";

test("an Org Owner invites a new person with a role in one App, who joins from the link @cross-browser", async ({
  page,
}) => {
  const { app } = await ownerWithMember(page, "invite");
  const email = uniqueEmail("invitee");
  const started = Date.now();

  await page.goto("/admin/org/users");
  await expect(page.getByRole("button", { name: "Invite people" })).toBeEnabled();
  await page.getByRole("button", { name: "Invite people" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email addresses").fill(email);
  await dialog.getByRole("button", { name: "Add a role" }).click();
  await dialog.getByLabel("Role", { exact: true }).selectOption({ label: "Demo Viewer" });
  await dialog.getByLabel("Where", { exact: true }).selectOption({ label: "App Sales" });
  await dialog.getByRole("button", { name: "Send invitations" }).click();
  await expect(dialog.getByText("Invited", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(email)).toBeVisible();

  const link = await linkFromMail(email);
  await page.context().clearCookies();
  await page.goto(link);
  await expect(page.getByText(/Join Org invite/)).toBeVisible();
  await page.getByRole("link", { name: "Create an account" }).click();
  await expect(page.getByLabel("Email address", { exact: true })).toHaveValue(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
  await page.goto(await linkFromMail(email, mailCount(email) - 1));
  await expect(page.getByText(`You're signed in as ${email.toLowerCase()}`)).toBeVisible();
  await page.getByRole("button", { name: /Accept and join/ }).click();
  await expect(page).not.toHaveURL(/\/invite\//);

  await page.goto(`/demo/${app}/projects`);
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  expectWithin("SC-001 invite to App opened", started, 3 * 60_000);

  // The link works once.
  await page.goto(link);
  await expect(page.getByText("This invitation isn't valid")).toBeVisible();
});

test("inviting with no role warns first, and suspending a member takes effect", async ({ page }) => {
  const { org, memberEmail } = await ownerWithMember(page, "suspend");
  await page.goto("/admin/org/users");
  await page.getByRole("button", { name: "Invite people" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email addresses").fill(uniqueEmail("no-role"));
  await dialog.getByRole("button", { name: "Send invitations" }).click();
  await expect(dialog.getByText("No roles chosen")).toBeVisible();
  await dialog.getByRole("button", { name: "Send without roles" }).click();
  await expect(dialog.getByText("Invited", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();

  await page
    .getByRole("row", { name: new RegExp(memberEmail, "i") })
    .getByRole("button", { name: /Actions for/ })
    .click();
  await page.getByRole("menuitem", { name: "Suspend" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Suspend" }).click();
  await expect(page.getByRole("row", { name: new RegExp(memberEmail, "i") }).getByText("Suspended")).toBeVisible();
  const [row] = await sql<{ status: string }>(
    `select m.status from core_platform.org_members m join core_platform.users u on u.id = m.user_id
     where m.org_id = $1 and u.email = $2`,
    [org, memberEmail.toLowerCase()],
  );
  expect(row?.status).toBe("suspended");
});
