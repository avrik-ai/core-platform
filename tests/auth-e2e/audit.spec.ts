/**
 * The audit log through the screens (008 US2, task T040; FR-014 to FR-019): filtering, a record's sheet and a copied
 * address that reproduces the view; the CSV export; an App Admin's view of their Apps only; and not found for a member.
 */
import { expect } from "@playwright/test";

import { assignRole, ownerWithMember, seedAuditActivity, sql, switchTo, test } from "./support";
import { readFileSync } from "node:fs";

test("filters the log, opens a record, and a copied address reproduces the view", async ({ page, context }) => {
  const { org, app } = await ownerWithMember(page, "audit-filter");
  const { formerEmail, formerId } = await seedAuditActivity(org, app);
  await page.goto("/admin/audit");
  await expect(page.getByText("Showing the last 7 days.")).toBeVisible();
  await expect(page.getByRole("row", { name: /Launch team/ })).toBeVisible();

  await page.getByLabel("Kind").selectOption({ label: "Decisions" });
  await page.getByLabel("Decision", { exact: true }).selectOption({ label: "Denied" });
  await expect(page).toHaveURL(/kind=authorization/);
  await expect(page).toHaveURL(/decision=deny/);
  await expect(page.getByRole("row", { name: /Launch team/ })).toHaveCount(0);
  // A list page with a denied item matches a Denied filter, and shows its item count.
  await expect(page.getByRole("row", { name: /=1\+1/ })).toContainText("2 items");

  const denial = page.getByRole("row", { name: /demo:project:delete/ });
  await expect(denial).toContainText(formerEmail);
  await denial.getByRole("button", { name: "View" }).click();
  const sheet = page.getByRole("dialog", { name: "Delete projects" });
  await expect(sheet).toContainText("demo::Project p-9");
  await expect(sheet.getByRole("table")).toContainText("Demo Viewer");
  await expect(sheet.getByRole("table")).toContainText("View projects");
  await expect(sheet).not.toContainText("permit (");
  await expect(page).toHaveURL(/record=/);

  // The copied address opens the same view: the filters and the record.
  const address = page.url();
  const other = await context.newPage();
  await other.goto(address);
  await expect(other.getByRole("dialog", { name: "Delete projects" })).toContainText("demo::Project p-9");
  await expect(other.getByLabel("Kind")).toHaveValue("authorization");
  await expect(other.getByLabel("Decision", { exact: true })).toHaveValue("deny");
  await other.close();

  await sheet.getByRole("link", { name: "Filter by this actor" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`actorId=${formerId}`));
  await expect(page.getByRole("row", { name: /demo:project:delete/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /=1\+1/ })).toHaveCount(0);
});

test("exports the current view as CSV, with formulas written as text", async ({ page }) => {
  const { org, app } = await ownerWithMember(page, "audit-export");
  await seedAuditActivity(org, app);
  await page.goto("/admin/audit?actorType=service_account");
  await expect(page.getByRole("row", { name: /=1\+1/ })).toBeVisible();
  const exporting = page.waitForEvent("download");
  await page.getByRole("button", { name: /^Export 1 record$/ }).click();
  const download = await exporting;
  expect(download.suggestedFilename()).toMatch(/^audit-.+\.csv$/);
  await expect(page.getByText("Downloaded 1 record.")).toBeVisible();
  const text = readFileSync((await download.path()) as string, "utf8");
  expect(text.charCodeAt(0)).toBe(0xfeff);
  const lines = text.slice(1).trim().split("\r\n");
  expect(lines[0]).toContain('"Time (UTC)"');
  expect(lines).toHaveLength(2);
  expect(lines[1]).toContain(`"'=1+1"`);
  expect(lines[1]).toContain('"demo:project:read"');
});

test("an App Admin sees only their Apps' records", async ({ page }) => {
  const { org, app, orgName, memberEmail } = await ownerWithMember(page, "audit-app-admin");
  await seedAuditActivity(org, app);
  await assignRole(org, memberEmail, "platform:app-admin", app);
  await switchTo(page, memberEmail, orgName);
  await page.goto("/admin/audit");
  await expect(page.getByText("Showing records for: Sales")).toBeVisible();
  await expect(page.getByRole("row", { name: /demo:project:delete/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /=1\+1/ })).toBeVisible();
  // Org-level records and the other App's are left out.
  await expect(page.getByRole("row", { name: /Launch team/ })).toHaveCount(0);
  await expect(page.getByText("support-secret-project")).toHaveCount(0);
  await expect(page.getByLabel("App", { exact: true }).locator("option")).toHaveText(["Every App shown", "Sales"]);
});

test("a member without the audit log gets not found", async ({ page }) => {
  const { orgName, memberEmail } = await ownerWithMember(page, "audit-member");
  await switchTo(page, memberEmail, orgName);
  await page.goto("/admin/audit");
  await expect(page.getByText("You don't have access to the audit log in this org.")).toBeVisible();
  const answer = await page.request.get("/api/core-platform/v1/audit");
  expect(answer.status()).toBe(404);
  expect(await answer.json()).toMatchObject({ error: "not_found" });
});

test("filters to module events and shows their module (feature 011)", async ({ page }) => {
  const { org, app } = await ownerWithMember(page, "audit-module-events");
  await sql(
    `insert into core_platform.audit_log
       (id, at, org_id, app_id, kind, module, actor_type, action, resource_type, resource_id, source, details)
     values (gen_random_uuid(), now() - interval '5 minutes', $1, $2, 'module_event', 'demo', 'system',
       'demo:project:export', 'demo::Project', 'p-42', 'demo-worker', $3::jsonb)`,
    [org, app, JSON.stringify({ rows: 7 })],
  );
  await page.goto("/admin/audit");
  await page.getByLabel("Kind").selectOption({ label: "Module events" });
  await expect(page).toHaveURL(/kind=module_event/);
  const row = page.getByRole("row", { name: /demo:project:export/ });
  await expect(row).toContainText("Module event");
  await expect(page.getByRole("row", { name: /Launch team/ })).toHaveCount(0);
  await row.getByRole("button", { name: "View" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toContainText("Module");
  await expect(sheet).toContainText("demo");
  await expect(sheet).toContainText('"rows": 7');

  // A module chosen in the address shows the Module filter, even when no installed module declares events.
  await page.goto("/admin/audit?module=demo");
  await expect(page.getByLabel("Module", { exact: true })).toHaveValue("demo");
  await expect(page.getByRole("row", { name: /demo:project:export/ })).toBeVisible();
});
