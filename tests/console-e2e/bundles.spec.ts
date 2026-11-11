/**
 * SC-009 (feature 007, task T028, research R3): opening one module's page loads none of another module's pages. The
 * status and reports modules each have a client view holding a marker string; a Notes page must fetch no script
 * containing either.
 */
import { expect, signInFast, test } from "./support";

const MARKERS = ["__STATUS_MODULE_MARKER__", "__REPORTS_MODULE_MARKER__"];

test("a Notes page loads no other module's client code (SC-009)", async ({ page }) => {
  const { readdirSync } = await import("node:fs");
  const modules = readdirSync(new URL("../../examples/modules/", import.meta.url));
  test.skip(
    !modules.includes("status") || !modules.includes("reports"),
    "needs the status and reports modules (T045, T057)",
  );

  const scripts: Promise<string>[] = [];
  page.on("response", (response) => {
    if (response.request().resourceType() === "script") scripts.push(response.text().catch(() => ""));
  });
  await signInFast(page, "owner");
  await page.goto("/demo/sales/notes/notes");
  await expect(page.getByText("Notes in this App")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const bodies = await Promise.all(scripts);
  expect(bodies.length).toBeGreaterThan(0);
  for (const marker of MARKERS) {
    expect(
      bodies.some((body) => body.includes(marker)),
      marker,
    ).toBe(false);
  }
});
