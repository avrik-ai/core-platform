/**
 * Conditions in the permission builder: it offers the built-in ones, reads them in plain words and refuses a value the
 * attribute doesn't declare.
 */
import { expect, signInFast, test } from "./support";

test("offers conditions, and refuses a value the attribute doesn't declare", async ({ page }) => {
  await signInFast(page, "owner");
  await page.goto("/demo/admin/security/policies");
  await page.getByRole("button", { name: "New permission set" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Name", { exact: true }).fill(`Conditions ${test.info().project.name}`);
  await sheet.getByLabel("Module", { exact: true }).selectOption({ label: "Notes" });
  await sheet.getByLabel("Resource type", { exact: true }).selectOption({ label: "Note" });
  await sheet.getByLabel("View notes", { exact: true }).check();
  await expect(sheet.getByText("Conditions (all must hold)")).toBeVisible();
  await sheet.getByLabel("Attribute is: Attribute", { exact: true }).selectOption({ label: "Visibility" });
  await sheet.getByLabel("Attribute is: Values", { exact: true }).fill("shared");
  await sheet.getByLabel("Tag is: Tag", { exact: true }).fill("team");
  await sheet.getByLabel("Tag is: Values", { exact: true }).fill("data, ml");
  await sheet.getByLabel("Only resources the person created", { exact: true }).check();
  await sheet.getByRole("button", { name: "Review changes" }).click();
  await expect(sheet.getByTestId("summary")).toContainText(
    "where Visibility is Shared, tag team is data or ml and they created it",
  );
  await sheet.getByLabel("Attribute is: Values", { exact: true }).fill("secret");
  await sheet.getByRole("button", { name: "Review changes" }).click();
  await expect(sheet.getByText(`"secret" isn't a possible visibility`).first()).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Save" })).toBeDisabled();
});
