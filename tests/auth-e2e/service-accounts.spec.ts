/**
 * Service accounts and API keys through the screens (008 US1, task T028; FR-001 to FR-013, SC-001): creating one,
 * giving it a role, creating a key, copying it and using it through the API; rotating with an overlap, then revoking;
 * an App Admin seeing only their App's; and the escalation message.
 */
import { expect, type Page } from "@playwright/test";

import {
  assignRole,
  assignServiceAccountRole,
  expectWithin,
  ownerWithMember,
  seedServiceAccount,
  seedServiceAccounts,
  switchTo,
  test,
  withKey,
} from "./support";

/** Creates a key on the open service account's Keys tab and returns it, read from the clipboard after Copy. */
async function createKey(page: Page, name: string) {
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("tab", { name: "Keys" }).click();
  await sheet.getByRole("button", { name: "Create key" }).click();
  const dialog = page.getByRole("dialog", { name: /New key for/ });
  await dialog.getByLabel("Name").fill(name);
  await expect(dialog.getByLabel("Expires in")).toHaveValue("90");
  await dialog.getByRole("button", { name: "Create key" }).click();
  await expect(dialog).toHaveCount(0);
  const panel = page.getByTestId("new-key");
  await expect(panel).toContainText("It won't be shown again.");
  await panel.getByRole("button", { name: "Copy the key" }).click();
  await expect(panel.getByRole("button", { name: "Copied the key" })).toBeVisible();
  const key = await page.evaluate(() => navigator.clipboard.readText());
  await expect(page.getByTestId("new-key-secret")).toHaveText(key);
  return key;
}

test.beforeEach(async ({ context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
});

test("creates a service account, gives it a role, and creates a key that works through the API (SC-001)", async ({
  page,
}) => {
  await ownerWithMember(page, "sa-create");
  const started = Date.now();
  await page.goto("/admin/service-accounts");
  await expect(page.getByText("No service accounts yet")).toBeVisible();
  await expect(page.getByText(/agents, integrations and pipelines/).first()).toBeVisible();
  await page.getByRole("button", { name: "Create a service account" }).click();
  const create = page.getByRole("dialog", { name: "New service account" });
  await create.getByLabel("Name").fill("Deploy bot");
  await create.getByLabel("Description").fill("Deploys from CI");
  await expect(create.getByLabel("Belongs to")).toHaveValue("");
  await create.getByRole("button", { name: "Create", exact: true }).click();

  // It opens on the Keys tab.
  const sheet = page.getByRole("dialog", { name: "Deploy bot" });
  await expect(sheet.getByRole("tab", { name: "Keys" })).toHaveAttribute("aria-selected", "true");
  await expect(sheet.getByText("No keys yet")).toBeVisible();

  await sheet.getByRole("tab", { name: "Roles" }).click();
  await sheet.getByRole("button", { name: "Give a role" }).click();
  const assign = page.getByRole("dialog", { name: "Give Deploy bot a role" });
  await assign.getByLabel("Role").selectOption({ label: "Auditor" });
  await assign.getByRole("button", { name: "Assign" }).click();
  await expect(assign).toHaveCount(0);
  await expect(sheet.getByRole("list", { name: "Roles of Deploy bot" })).toContainText("Auditor");

  const key = await createKey(page, "CI");
  expect(key).toMatch(/^acp_/);
  expectWithin("SC-001: service account with a role and a copied key", started, 120_000);

  // The key acts as the service account: its role allows reading roles, and nothing lets it manage service accounts.
  expect((await withKey(key, "/authz/roles")).status).toBe(200);
  expect((await withKey(key, "/service-accounts")).status).toBe(404);

  await page.keyboard.press("Escape");
  const row = page.getByRole("row", { name: /Deploy bot/ });
  await expect(row).toContainText("Whole org");
  await expect(row).toContainText("Auditor");
  await expect(row.getByRole("cell").nth(4)).toHaveText("1");
});

test("rotates a key with an overlap, then revokes the old one", async ({ page }) => {
  const { org } = await ownerWithMember(page, "sa-rotate");
  const id = await seedServiceAccount(org, "Nightly job");
  await assignServiceAccountRole(org, id, "platform:auditor");
  await page.goto("/admin/service-accounts");
  await page.getByRole("button", { name: "Nightly job", exact: true }).click();
  const old = await createKey(page, "Runner");
  expect((await withKey(old, "/authz/roles")).status).toBe(200);

  const sheet = page.getByRole("dialog", { name: "Nightly job" });
  await sheet.getByRole("button", { name: "Actions for Runner" }).click();
  await page.getByRole("menuitem", { name: "Rotate" }).click();
  const rotate = page.getByRole("dialog", { name: "Rotate Runner?" });
  await expect(rotate.getByLabel(/^1 day/)).toBeChecked();
  await rotate.getByLabel(/^1 hour/).check();
  await rotate.getByRole("button", { name: "Rotate key" }).click();
  await expect(rotate).toHaveCount(0);
  await page.getByTestId("new-key").getByRole("button", { name: "Copy the key" }).click();
  const fresh = await page.evaluate(() => navigator.clipboard.readText());
  expect(fresh).not.toBe(old);

  // Both work during the overlap.
  const overlapping = sheet.getByRole("row", { name: /Rotated, still working/ });
  await expect(overlapping).toContainText("Until");
  expect((await withKey(old, "/authz/roles")).status).toBe(200);
  expect((await withKey(fresh, "/authz/roles")).status).toBe(200);

  await overlapping.getByRole("button", { name: "Actions for Runner" }).click();
  await page.getByRole("menuitem", { name: "Revoke" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Revoke Runner?" });
  await expect(confirm).toContainText("can't be undone");
  await confirm.getByRole("button", { name: "Revoke key" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(sheet.getByRole("row", { name: /Revoked/ })).toBeVisible();
  expect((await withKey(old, "/authz/roles")).status).toBe(401);
  expect((await withKey(fresh, "/authz/roles")).status).toBe(200);
});

test("an App Admin sees and creates only their App's service accounts", async ({ page }) => {
  const { org, app, orgName, memberEmail } = await ownerWithMember(page, "sa-app-admin");
  await seedServiceAccounts(org, app);
  await assignRole(org, memberEmail, "platform:app-admin", app);
  // They also use the demo module in Sales, so they hold Demo Viewer's access and may give it.
  await assignRole(org, memberEmail, "demo:viewer", app);
  await switchTo(page, memberEmail, orgName);

  await page.goto("/admin/service-accounts");
  await expect(page.getByRole("button", { name: "Sales agent", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Org pipeline", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Support bot", exact: true })).toHaveCount(0);
  await expect(page.getByRole("row", { name: /Sales agent/ })).toContainText("App Sales");

  await page.getByRole("button", { name: "New service account" }).click();
  const create = page.getByRole("dialog", { name: "New service account" });
  const owner = create.getByLabel("Belongs to");
  await expect(owner.locator("option")).toHaveText(["App Sales"]);
  await create.getByLabel("Name").fill("Sales sync");
  await create.getByRole("button", { name: "Create", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Sales sync" });
  await expect(sheet.getByText("App Sales.").first()).toBeVisible();

  // Its keys and roles are fixed to Sales.
  await sheet.getByRole("button", { name: "Create key" }).click();
  await expect(page.getByRole("dialog", { name: /New key for/ }).getByLabel("Can reach")).toHaveValue("Only App Sales");
  await page
    .getByRole("dialog", { name: /New key for/ })
    .getByRole("button", { name: "Cancel" })
    .click();
  await sheet.getByRole("tab", { name: "Roles" }).click();
  await sheet.getByRole("button", { name: "Give a role" }).click();
  const assign = page.getByRole("dialog", { name: "Give Sales sync a role" });
  await expect(assign.getByLabel("Where")).toHaveValue("App Sales");
  // A role with access the App Admin doesn't hold is refused in feature 004's wording; one they hold isn't.
  await assign.getByLabel("Role").selectOption({ label: "Demo Editor" });
  await assign.getByRole("button", { name: "Assign" }).click();
  await expect(assign.getByRole("alert")).toContainText(
    /You can't grant access you don't have yourself: .*Edit projects \(Sales\)/,
  );
  await assign.getByLabel("Role").selectOption({ label: "Demo Viewer" });
  await assign.getByRole("button", { name: "Assign" }).click();
  await expect(assign).toHaveCount(0);
  await expect(sheet.getByRole("list", { name: "Roles of Sales sync" })).toContainText("Demo Viewer");
});

test("refuses a key for a service account with more access than the admin, naming what's missing", async ({ page }) => {
  const { org, orgName, memberEmail } = await ownerWithMember(page, "sa-escalation");
  const id = await seedServiceAccount(org, "Owner robot");
  await assignServiceAccountRole(org, id, "platform:org-owner");
  await assignRole(org, memberEmail, "platform:org-admin");
  await switchTo(page, memberEmail, orgName);

  await page.goto("/admin/service-accounts");
  await page.getByRole("button", { name: "Owner robot", exact: true }).click();
  await page.getByRole("dialog", { name: "Owner robot" }).getByRole("button", { name: "Create key" }).click();
  const dialog = page.getByRole("dialog", { name: /New key for/ });
  await dialog.getByLabel("Name").fill("Too much");
  await dialog.getByRole("button", { name: "Create key" }).click();
  const refusal = dialog.getByRole("alert");
  await expect(refusal).toContainText("The key wasn't created");
  await expect(refusal).toContainText("You can't grant access you don't have yourself");
  // Feature 004's wording, naming the access the service account holds and the admin doesn't.
  await expect(refusal).toContainText(/don't have yourself: .+\(whole org\)/);
});
