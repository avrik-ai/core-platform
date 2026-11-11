/**
 * US5 through the screens (005 task T048, quickstart scenarios 12 and 13): turning Demo off and on in an App, its
 * settings tab saving valid values and refusing invalid ones per field, and a paid module that can't be turned on.
 */
import { expect } from "@playwright/test";

import { ownerWithMember, test } from "./support";

test("an App's modules turn off and on, and a module's settings are checked per field @cross-browser", async ({
  page,
}) => {
  const { app } = await ownerWithMember(page, "modules");
  await page.goto(`/demo/${app}/settings`);
  await page.getByRole("tab", { name: "Modules" }).click();
  await expect(page.getByRole("switch", { name: "Paid on in this App" })).toBeDisabled();
  await expect(page.getByText("Your org isn't licensed for this module.")).toBeVisible();

  // The module's own tab, with the generic form.
  await page.getByRole("tab", { name: "Demo" }).click();
  await page.getByLabel("Most projects").fill("5000");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText(/1000/)).toBeVisible();
  await page.getByLabel("Most projects").fill("12");
  await page.getByLabel("Default environment").selectOption("production");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("status")).toHaveText("Saved.");

  // Off: the App's projects are gone; on again: the settings are kept.
  await page.getByRole("tab", { name: "Modules" }).click();
  await page.getByRole("switch", { name: "Demo on in this App" }).click();
  await expect(page.getByRole("tab", { name: "Demo" })).toHaveCount(0);
  await page.goto(`/demo/${app}/projects`);
  await expect(page.getByTestId("empty")).toBeVisible();
  await page.goto(`/demo/${app}/settings`);
  await page.getByRole("tab", { name: "Modules" }).click();
  await page.getByRole("switch", { name: "Demo on in this App" }).click();
  await page.getByRole("tab", { name: "Demo" }).click();
  await expect(page.getByLabel("Most projects")).toHaveValue("12");
});
