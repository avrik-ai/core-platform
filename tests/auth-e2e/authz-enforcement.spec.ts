/**
 * US1 through the browser (004 task T026, SC-001, SC-008): editing a URL or calling a route directly never grants
 * access, lists show only what's allowed, and no response ever carries policy text.
 */
import { expect } from "@playwright/test";

import { assignRole, chooseOrg, createApp, forbidPolicyText, joinOrg, signUp, test, uniqueEmail } from "./support";

async function memberWithApps(page: import("@playwright/test").Page, prefix: string) {
  const email = uniqueEmail(prefix);
  await signUp(page, email);
  const name = `Org ${prefix} ${Date.now()}`;
  const org = await joinOrg(email, name);
  const appA = await createApp(org, "Sales");
  const appB = await createApp(org, "Marketing");
  await chooseOrg(page, name);
  return { email, org, appA, appB };
}

test("editing the URL to another App's project shows the same page as a missing project @cross-browser", async ({
  page,
}) => {
  const done = forbidPolicyText(page);
  const { email, org, appA, appB } = await memberWithApps(page, "url-edit");
  await assignRole(org, email, "demo:viewer", appA);

  await page.goto(`/demo/${appA}/projects/${appA}--p1`);
  await expect(page.getByTestId("project-name")).toHaveText("Atlas");

  const denied = await page.goto(`/demo/${appB}/projects/${appB}--p1`);
  const deniedText = await page.locator("body").innerText();
  const missing = await page.goto(`/demo/${appA}/projects/${appA}--p99`);
  const missingText = await page.locator("body").innerText();
  expect(denied?.status()).toBe(404);
  expect(missing?.status()).toBe(404);
  expect(deniedText).toBe(missingText);

  // Allowed in both Apps, but B's project through App A's URL is still not found (FR-014).
  await assignRole(org, email, "demo:viewer", appB);
  expect((await page.goto(`/demo/${appA}/projects/${appB}--p1`))?.status()).toBe(404);
  expect((await page.goto(`/demo/${appB}/projects/${appB}--p1`))?.status()).toBe(200);
  done();
});

test("a viewer can't delete by calling the route directly, and an editor can", async ({ page }) => {
  const done = forbidPolicyText(page);
  const { email, org, appA } = await memberWithApps(page, "direct-call");
  await assignRole(org, email, "demo:viewer", appA);
  await page.goto(`/demo/${appA}/projects/${appA}--p2`);
  await expect(page.getByRole("button", { name: "Delete" })).toBeDisabled();

  const refused = await page.request.delete(`/api/demo/projects/${appA}--p2?app=${appA}`);
  expect(refused.status()).toBe(404);
  expect(await refused.json()).toMatchObject({ error: "not_found" });
  await page.reload();
  await expect(page.getByTestId("project-name")).toHaveText("Borealis");

  await assignRole(org, email, "demo:admin", appA);
  await page.reload();
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("status")).toHaveText("Deleted");
  expect((await page.goto(`/demo/${appA}/projects/${appA}--p2`))?.status()).toBe(404);
  done();
});

test("a list shows only what the person may see", async ({ page }) => {
  const done = forbidPolicyText(page);
  const { email, org, appA, appB } = await memberWithApps(page, "lists");
  await assignRole(org, email, "demo:viewer", appA);
  await page.goto(`/demo/${appA}/projects`);
  await expect(page.getByTestId("projects").getByRole("listitem")).toHaveCount(6);
  await page.goto(`/demo/${appB}/projects`);
  await expect(page.getByTestId("empty")).toBeVisible();
  done();
});

test("a signed-out person is sent to sign in, not shown not found", async ({ page }) => {
  await page.goto("/demo/00000000-0000-7000-8000-000000000000/projects");
  await expect(page).toHaveURL(/\/sign-in/);
});
