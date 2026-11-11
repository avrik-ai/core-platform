/**
 * User Story 4 (feature 007, task T056, SC-003): the same notes module, unchanged, in a host console with other modules
 * and in a standalone console of its own. `pnpm test:console-e2e --grep @notes` runs the Notes tests in the reference
 * console; with CONSOLE=standalone, the same tests run against examples/standalone.
 */
import type { Page } from "@playwright/test";

import { expect, signInFast, test } from "./support";

const standalone = process.env.CONSOLE === "standalone";
const groupLabels = (page: Page) => page.locator("[data-sidebar=sidebar] [data-sidebar=group-label]");

test("Notes is grouped under its name in the host, and shown directly when it's the only module @notes", async ({
  page,
}) => {
  await signInFast(page, "owner");
  await page.goto("/demo/sales/home");
  await expect(page.locator("[data-sidebar=sidebar]").getByRole("link", { name: "Notebooks" })).toBeVisible();
  const labels = await groupLabels(page).allTextContents();
  if (standalone) {
    expect(labels).not.toContain("Notes");
  } else {
    expect(labels).toEqual(expect.arrayContaining(["Notes", "Status"]));
  }
});
