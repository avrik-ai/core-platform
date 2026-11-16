/**
 * US4 through the screens (004 task T044, SC-005): an admin builds two permission sets and a role from them, reviews
 * each summary, assigns the role, and the assignee's access follows; guardrails and rollback work; no Cedar is shown.
 */
import { expect, type Page } from "@playwright/test";

import { forbidPolicyText, ownerWithMember, PASSWORD, signIn, test } from "./support";

async function buildSet(page: Page, name: string, type: "Project" | "Document", action: string, sandboxOnly: boolean) {
  await page.getByRole("button", { name: "New permission set" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Name", { exact: true }).fill(name);
  await sheet.getByLabel("Module", { exact: true }).selectOption({ label: "Demo" });
  await sheet.getByLabel("Resource type", { exact: true }).selectOption({ label: type });
  await sheet.getByLabel(action, { exact: true }).check();
  await sheet.getByLabel("Scope", { exact: true }).selectOption("apps");
  await sheet.getByLabel("Sales", { exact: true }).check();
  // Feature 012: conditions come from the test extension's rule kinds.
  if (sandboxOnly) {
    await sheet.getByLabel("Attribute is: Attribute", { exact: true }).selectOption("environment");
    await sheet.getByLabel("Attribute is: Values", { exact: true }).fill("sandbox");
  }
  await sheet.getByRole("button", { name: "Review changes" }).click();
  await expect(sheet.getByTestId("summary")).toContainText(`Allow: ${action}, in App Sales`);
  await expect(sheet.getByTestId("changes")).toContainText("Added:");
  await expect(sheet.getByTestId("affected")).toContainText("Affects 0 roles");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByRole("cell", { name, exact: true })).toBeVisible();
}

test("an admin builds a role from two sets, reviews and assigns it, and the access follows @cross-browser", async ({
  page,
}) => {
  const done = forbidPolicyText(page);
  const { app, memberEmail } = await ownerWithMember(page, "builder");
  const started = Date.now();
  await page.goto("/admin/security/policies");
  await buildSet(page, "Read sandbox projects in Sales", "Project", "View projects", true);
  await buildSet(page, "Read documents in Sales", "Document", "View documents", false);

  await page.goto("/admin/security/roles");
  await page.getByRole("button", { name: "New role" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Name", { exact: true }).fill("Analyst");
  await form.getByLabel("Read sandbox projects in Sales", { exact: true }).check();
  await form.getByLabel("Read documents in Sales", { exact: true }).check();
  await form.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Actions for Analyst" }).click();
  await page.getByRole("menuitem", { name: "View" }).click();
  await page.getByRole("button", { name: "Assign", exact: true }).click();
  const assign = page.getByRole("dialog", { name: "Assign Analyst" });
  await assign.getByLabel("Who").selectOption({ label: `User: ${memberEmail}` });
  await assign.getByLabel("Where").selectOption({ label: "App Sales" });
  await assign.getByRole("button", { name: "Assign" }).click();
  await expect(page.getByRole("list", { name: "Assignments" })).toContainText(memberEmail);
  expect(Date.now() - started).toBeLessThan(5 * 60_000);

  // The assignee now sees only sandbox projects in Sales.
  await page.context().clearCookies();
  await page.goto("/sign-in");
  await signIn(page, memberEmail, PASSWORD);
  await expect(page).not.toHaveURL(/sign-in/);
  await page.goto(`/demo/${app}/projects`);
  await expect(page.getByTestId("projects").getByRole("listitem")).toHaveCount(3);
  done();
});

test("an Org Owner adds a guardrail with an exemption, then rolls a set back", async ({ page }) => {
  const done = forbidPolicyText(page);
  await ownerWithMember(page, "guardrail");
  await page.goto("/admin/security/policies");
  await page.getByRole("tab", { name: "Guardrails" }).click();
  await page.getByRole("button", { name: "New guardrail" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Name", { exact: true }).fill("No production deletes");
  await sheet.getByLabel("Module", { exact: true }).selectOption({ label: "Demo" });
  await sheet.getByLabel("Delete projects", { exact: true }).check();
  await sheet.getByLabel("Attribute is: Attribute", { exact: true }).selectOption("environment");
  await sheet.getByLabel("Attribute is: Values", { exact: true }).fill("production");
  const exempt = sheet.getByLabel("Demo Admin", { exact: true });
  await expect(exempt).toBeEnabled();
  await exempt.check();
  await sheet.getByRole("button", { name: "Review changes" }).click();
  await expect(sheet.getByTestId("summary")).toContainText("Exempt roles: Demo Admin.");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("cell", { name: "No production deletes", exact: true })).toBeVisible();

  // Change it, then roll back to version 1.
  await page.getByRole("button", { name: "Open No production deletes" }).click();
  await page.getByRole("dialog").getByLabel("Name", { exact: true }).fill("No production deletes v2");
  await page.getByRole("dialog").getByRole("button", { name: "Review changes" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Open No production deletes v2" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Roll back to version 1" }).click();
  await page.getByRole("button", { name: "Open No production deletes v2" }).click();
  await expect(page.getByRole("dialog")).toContainText("Version 3 (rolled back to 1)");
  await expect(page.getByRole("dialog")).not.toContainText(/permit|forbid/);
  done();
});
