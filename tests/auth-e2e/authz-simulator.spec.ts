/**
 * US5 through the screens (004 task T053, SC-006): the simulator shows a guardrail's deny and names it, and the
 * effective-permissions grid shows "Allowed on some" for a conditional rule.
 */
import { expect } from "@playwright/test";

import { assignRole, authzApi, forbidPolicyText, ownerWithMember, test } from "./support";

test("the simulator names the guardrail behind a deny, and the grid shows conditional access", async ({ page }) => {
  const done = forbidPolicyText(page);
  const { org, app, memberEmail } = await ownerWithMember(page, "simulator");
  await assignRole(org, memberEmail, "demo:owner", app);
  await page.goto("/admin/security/simulator");
  await authzApi(page, "PUT", "/permission-sets", {
    kind: "guardrail",
    name: "No production deletes",
    rules: [
      {
        effect: "deny",
        module: "demo",
        resourceType: "Project",
        actions: ["demo:project:delete"],
        scope: { kind: "assigned" },
        conditions: [{ kind: "attribute", name: "environment", values: ["production"] }],
      },
    ],
    guardrail: { apps: "all", exemptRoleIds: [] },
    baseVersion: null,
  });

  await page.getByLabel("Who").selectOption({ label: `User: ${memberEmail}` });
  await page.getByLabel("Action").selectOption({ label: "Delete projects" });
  await page.getByLabel("App").selectOption({ label: "App Sales" });
  await page.getByLabel("Environment").selectOption("production");
  await page.getByRole("button", { name: "Simulate" }).click();
  const result = page.getByRole("status").filter({ hasText: /Allow|Deny/ });
  await expect(result).toContainText("Deny");
  await expect(result).toContainText("Guardrail No production deletes");
  await page.getByLabel("Environment").selectOption("sandbox");
  await page.getByRole("button", { name: "Simulate" }).click();
  await expect(result).toContainText("Allow");
  await expect(result).toContainText("Demo Owner");

  // A sandbox-only role shows as allowed on some.
  const set = await authzApi(page, "PUT", "/permission-sets", {
    kind: "role",
    name: "Edit sandbox",
    rules: [
      {
        effect: "allow",
        module: "demo",
        resourceType: "Document",
        actions: ["demo:document:delete"],
        scope: { kind: "assigned" },
        conditions: [{ kind: "createdByMe" }],
      },
    ],
    baseVersion: null,
  });
  const role = await authzApi(page, "POST", "/roles", {
    name: "Own documents",
    scope: "app",
    permissionSetIds: [set.id],
  });
  const directory = await authzApi(page, "GET", "/directory");
  const member = directory.principals.find((p: { label: string }) => p.label === memberEmail.toLowerCase());
  await authzApi(page, "POST", "/assignments", {
    roleId: role.id,
    principal: { type: "user", id: member.id },
    appId: null,
  });
  await page.goto("/admin/security/effective");
  await page.getByLabel("Who").selectOption({ label: `User: ${memberEmail}` });
  await expect(page.getByRole("row", { name: /Delete documents/ })).toContainText("Allowed");
  await page.getByLabel("Where").selectOption({ label: "The whole org" });
  await expect(page.getByRole("row", { name: /View projects/ })).toContainText("Allowed on some");
  done();
});
