/**
 * US6 through the screens (005 task T056, quickstart scenarios 14 to 16): renaming the org and changing its address and
 * logo; scheduling its deletion, which cuts members off, and cancelling it; creating an org from the console.
 */
import { expect } from "@playwright/test";

import { chooseOrg, ownerWithMember, signIn, sql, test } from "./support";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test("an Org Owner renames the org, sets a logo, schedules its deletion and cancels it @cross-browser", async ({
  page,
}) => {
  const { org, orgName, memberEmail } = await ownerWithMember(page, "orgset");
  await page.goto("/admin/general");
  const renamed = `${orgName} Renamed`;
  await page.getByLabel("Name", { exact: true }).fill(renamed);
  const address = `renamed-${Date.now()}`;
  await page.getByLabel("Address", { exact: true }).fill(address);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status")).toHaveText("Saved.");

  // Audit log retention (008 T064): Forever by default, saved with the rest of the settings.
  const retention = page.getByLabel("Audit log retention");
  await expect(retention).toHaveValue("");
  await expect(retention.locator("option:checked")).toHaveText("Forever");
  await expect(
    page.getByText("Records older than this are removed daily. Changes take effect at the next run."),
  ).toBeVisible();
  await retention.selectOption({ label: "2 years" });
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status")).toHaveText("Saved.");
  await expect
    .poll(async () => {
      const [kept] = await sql<{ days: number | null }>(
        "select audit_retention_days as days from core_platform.orgs where id = $1",
        [org],
      );
      return kept?.days;
    })
    .toBe(730);
  await page.reload();
  await expect(page.getByLabel("Audit log retention")).toHaveValue("730");
  await page.getByLabel("Logo").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: PNG });
  await expect(page.getByRole("button", { name: "Remove the logo" })).toBeVisible();

  await page.getByRole("button", { name: "Delete organization" }).click();
  await page.getByRole("alertdialog").getByLabel("Organization name").fill(renamed);
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText(`${renamed} is scheduled for deletion`)).toBeVisible();
  const [scheduled] = await sql<{ removed: boolean }>(
    "select removed_at is not null as removed from core_platform.orgs where id = $1",
    [org],
  );
  expect(scheduled?.removed).toBe(true);

  // A member is cut off at once.
  const context = await page.context().browser()?.newContext();
  const other = await context?.newPage();
  if (other) {
    await other.goto("/sign-in");
    await signIn(other, memberEmail);
    await expect(other).not.toHaveURL(/sign-in/);
    await other.goto("/org");
    await expect(other).toHaveURL(/no-org|choose-org/);
    await context?.close();
  }

  await page.getByRole("button", { name: "Cancel the deletion" }).click();
  await expect(page).toHaveURL(/\/$/);
  const [restored] = await sql<{ removed: boolean }>(
    "select removed_at is not null as removed from core_platform.orgs where id = $1",
    [org],
  );
  expect(restored?.removed).toBe(false);
});

test("a signed-in person creates an org and becomes its Org Owner", async ({ page }) => {
  const { orgName } = await ownerWithMember(page, "neworg");
  await page.goto("/orgs/new");
  const name = `Fresh ${Date.now()}`;
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("button", { name: /^Organization:/ })).toContainText(name);
  await page.goto("/admin/general");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(name);
  await chooseOrg(page, orgName);
});
