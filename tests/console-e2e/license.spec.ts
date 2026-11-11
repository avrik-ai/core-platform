/**
 * Licensing in the reference console (feature 009, tasks T029, T038, T045, T052 and T066): activating a key on License
 * and modules, the upgrade screen, the stages with their notices and the renewal screen, seats and App limits, and the
 * org's plan in Settings. Keys are signed with the run's in-memory test key pair (playwright.config.ts).
 */
import type { Page } from "@playwright/test";

import { claims, tamper } from "../support/license-signer";
import {
  BASE_URL,
  builtInRoleId,
  clearDemoLicensing,
  demoClaims,
  demoOrgId,
  expect,
  grantDemo,
  insertDemoKey,
  signInFast,
  signKey,
  sql,
  test,
} from "./support";

const REPORTS = "/demo/sales/reports/reports";
const LICENSE = "/demo/admin/general/license";
const sidebar = (page: Page) => page.locator("[data-sidebar=sidebar]");
const unavailable = (page: Page) => page.getByTestId("module-not-included");

test.describe.configure({ mode: "serial" });
test.beforeEach(clearDemoLicensing);
test.afterAll(clearDemoLicensing);

async function addKey(page: Page, key: string) {
  await page.getByLabel(/Add a license key|Replace the org's license key/).fill(key);
  await page.getByRole("button", { name: /Add key|Replace key/ }).click();
}

test.describe("US1: activating a key", () => {
  test("an Org Owner adds a key, and Reports opens on the next navigation", async ({ page }) => {
    await signInFast(page, "owner");
    await page.goto(REPORTS);
    await expect(unavailable(page)).toHaveAttribute("data-variant", "upgrade");
    await page.goto(LICENSE);
    await expect(page.getByTestId("license-screen")).toBeVisible();
    await addKey(page, await signKey(await demoClaims(200, { customer: "Example Corp" })));
    await expect(page.getByRole("status")).toContainText("The license key was added");
    await expect(page.getByTestId("license-key-org")).toContainText("Example Corp");
    await expect(page.getByTestId("license-key-org")).toContainText("Test license");
    await expect(page.getByTestId("license-module-reports")).toContainText("Active");
    await page.goto(REPORTS);
    await expect(page.getByText("Usage reports for Sales.")).toBeVisible();
    await expect(sidebar(page).getByRole("link", { name: "Reports" })).toBeVisible();
  });

  test("refuses a tampered key, another org's, an ended one and one not yet valid, each with its reason", async ({
    page,
  }) => {
    await signInFast(page, "owner");
    await page.goto(LICENSE);
    const now = Math.floor(Date.now() / 1000);
    const cases: [string, RegExp][] = [
      [tamper(await signKey(await demoClaims(100))), /changed since it was issued/],
      [
        await signKey(claims({ scope: { org: "6f1c2d8e-4b7a-4c1e-9d0f-2a3b4c5d6e7f" } })),
        /another org or installation/,
      ],
      [await signKey(await demoClaims(-60)), /has ended, including its read-only period/],
      [await signKey(await demoClaims(100, { nbf: now + 86_400 })), /hasn't started yet/],
    ];
    for (const [key, reason] of cases) {
      await addKey(page, key);
      await expect(page.getByRole("alert").filter({ hasText: "The key wasn't added" })).toContainText(reason);
    }
    expect(await sql("select 1 from core_platform.licenses where org_id = $1", [await demoOrgId()])).toEqual([]);
  });

  test("replaces and removes the key, and the upgrade screen returns", async ({ page }) => {
    await signInFast(page, "owner");
    await page.goto(LICENSE);
    await addKey(page, await signKey(await demoClaims(100)));
    await expect(page.getByRole("status")).toContainText("added");
    await addKey(page, await signKey(await demoClaims(300, { customer: "Renewed Corp" })));
    await expect(page.getByRole("status")).toContainText("replaced");
    await expect(page.getByTestId("license-key-org")).toContainText("Renewed Corp");
    await page.getByRole("button", { name: "Remove key" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
    await expect(page.getByRole("status")).toContainText("removed");
    await page.goto(REPORTS);
    await expect(unavailable(page)).toHaveAttribute("data-variant", "upgrade");
  });

  test("is not found for someone without license management, and isn't in their menu", async ({ page }) => {
    await signInFast(page, "userAdmin");
    const response = await page.goto(LICENSE);
    expect(response?.status()).toBe(404);
    await page.goto("/demo/settings/profile");
    await expect(sidebar(page).getByRole("link", { name: "License and modules" })).toHaveCount(0);
  });
});

test.describe("US2: the upgrade screen", () => {
  test("shows Reports' own text and link, and the license link only to the Org Owner", async ({ browser }) => {
    const member = await browser.newPage();
    await signInFast(member, "notesViewerInSales");
    for (const address of [REPORTS, "/demo/admin/m/reports/org"]) {
      await member.goto(address);
      await expect(unavailable(member)).toHaveAttribute("data-variant", "upgrade");
      await expect(unavailable(member)).toContainText("Reports shows how each App is used");
      await expect(unavailable(member).getByRole("link", { name: "See plans" })).toHaveAttribute(
        "href",
        "https://example.com/reports",
      );
      await expect(unavailable(member).getByRole("link", { name: "Manage license" })).toHaveCount(0);
      await expect(member.getByText("Usage reports for")).toHaveCount(0);
    }
    const owner = await browser.newPage();
    await signInFast(owner, "owner");
    await owner.goto(REPORTS);
    await expect(unavailable(owner).getByRole("link", { name: "Manage license" })).toHaveAttribute("href", LICENSE);
    await member.close();
    await owner.close();
  });

  test("audits the refused action as module-not-entitled, and leaves Notes and the platform alone", async ({
    page,
  }) => {
    await signInFast(page, "owner");
    await page.goto(REPORTS);
    // The shell's batch decision for the menus decided Reports' action, refused with the reason.
    const [record] = await sql<{ item: { allowed: boolean; error?: string } }>(
      `select item from core_platform.audit_log, jsonb_array_elements(details -> 'items') item
        where org_id = $1 and kind = 'authorization' and item ->> 'action' = 'reports:report:read'
        order by at desc limit 1`,
      [await demoOrgId()],
    );
    expect(record?.item).toMatchObject({ allowed: false, error: "module-not-entitled" });
    const notes = await page.goto("/demo/sales/notes/notes");
    expect(notes?.status()).toBe(200);
    await expect(page.getByText("Notes in this App")).toBeVisible();
    await expect(sidebar(page).getByRole("link", { name: "Reports" })).toHaveCount(0);
  });
});

test.describe("US3: warning, grace, read-only and locked", () => {
  test("an expiring key shows the Org Owner a notice, and members none", async ({ browser }) => {
    await insertDemoKey(10);
    const owner = await browser.newPage();
    await signInFast(owner, "owner");
    await owner.goto("/demo/sales/home");
    await expect(owner.getByTestId("license-notices")).toContainText("The Reports license ends on");
    const member = await browser.newPage();
    await signInFast(member, "notesViewerInSales");
    await member.goto("/demo/sales/home");
    await expect(member.getByTestId("console-content")).toBeVisible();
    await expect(member.getByTestId("license-notices")).toHaveCount(0);
    await owner.close();
    await member.close();
  });

  test("grace keeps Reports working, with a notice", async ({ page }) => {
    await insertDemoKey(-5);
    await signInFast(page, "owner");
    await page.goto(REPORTS);
    await expect(page.getByText("Usage reports for Sales.")).toBeVisible();
    await expect(page.getByTestId("license-notices")).toContainText("The Reports license has ended");
  });

  test("read-only shows the notice, disables New report, and the server refuses it", async ({ page }) => {
    await insertDemoKey(-20);
    await signInFast(page, "owner");
    await page.goto(REPORTS);
    await expect(page.getByTestId("read-only-notice")).toContainText(
      "Reports is read-only until the license is renewed",
    );
    const create = page.getByRole("button", { name: "New report" });
    await expect(create).toBeDisabled();
    await create.hover({ force: true });
    await expect(page.getByText("Reports is read-only until the license is renewed.").last()).toBeVisible();
    // Past the screen: the server action still refuses it, as not found.
    await create.evaluate((button) => {
      const submit = button as HTMLButtonElement;
      submit.removeAttribute("disabled");
      submit.form?.requestSubmit(submit);
    });
    await expect(page.getByTestId("console-not-found")).toBeVisible();
  });

  test("locked shows the renewal screen, and a renewed key restores everything", async ({ page }) => {
    await grantDemo({ endsInDays: -50 });
    await signInFast(page, "owner");
    await page.goto(REPORTS);
    await expect(unavailable(page)).toHaveAttribute("data-variant", "renew");
    await expect(unavailable(page)).toContainText("Your Reports data is kept");
    // Locked modules stay in the menu, leading to the renewal screen (FR-017a).
    await expect(sidebar(page).getByRole("link", { name: "Reports" })).toBeVisible();
    await insertDemoKey(365);
    await page.goto(REPORTS);
    await expect(page.getByText("Usage reports for Sales.")).toBeVisible();
    await expect(page.getByRole("button", { name: "New report" })).toBeEnabled();
  });
});

test.describe("US4: seats and App limits", () => {
  test("an Org Owner assigns the only seat, the holder opens Reports, and the owner sees the no-seat screen", async ({
    browser,
  }) => {
    await grantDemo({ limits: { seats: 1 } });
    const orgId = await demoOrgId();
    const [viewer] = await sql<{ id: string }>("select id from core_platform.users where email = 'viewer@example.com'");
    await sql(
      `insert into core_platform.role_assignments (id, org_id, role_id, principal_type, user_id)
       values (gen_random_uuid(), $1, $2, 'user', $3) on conflict do nothing`,
      [orgId, builtInRoleId("reports:viewer"), viewer?.id],
    );
    try {
      const owner = await browser.newPage();
      await signInFast(owner, "owner");
      await owner.goto(LICENSE);
      const limits = owner.getByTestId("license-limits-reports");
      await expect(limits).toContainText("0 of 1 seats assigned");
      await limits.getByLabel("Assign a seat").selectOption({ label: "Vera Viewer (viewer@example.com) · waiting" });
      await limits.getByRole("button", { name: "Assign seat" }).click();
      await expect(limits).toContainText("1 of 1 seats assigned");
      // The limit is enforced: no second seat.
      await limits.getByLabel("Assign a seat").selectOption({ index: 1 });
      await limits.getByRole("button", { name: "Assign seat" }).click();
      await expect(limits.getByRole("alert")).toContainText("All 1 seats are assigned");

      const holder = await browser.newPage();
      await signInFast(holder, "notesViewerInSales");
      await holder.goto(REPORTS);
      await expect(holder.getByText("Usage reports for Sales.")).toBeVisible();

      await owner.goto(REPORTS);
      await expect(unavailable(owner)).toHaveAttribute("data-variant", "no-seat");
      await expect(unavailable(owner)).toContainText("Ask Demo Admin to assign you a seat");
      await owner.close();
      await holder.close();
    } finally {
      await sql("delete from core_platform.role_assignments where org_id = $1 and role_id = $2", [
        orgId,
        builtInRoleId("reports:viewer"),
      ]);
    }
  });

  test("turning Reports on past its App limit is refused, and inviting with a Reports role still works", async ({
    page,
  }) => {
    await grantDemo({ limits: { apps: 1 } });
    await signInFast(page, "owner");
    const orgId = await demoOrgId();
    const [marketing] = await sql<{ id: string }>(
      "select id from core_platform.apps where org_id = $1 and slug = 'marketing'",
      [orgId],
    );
    const headers = { origin: BASE_URL, "x-core-platform-org": orgId };
    const enable = await page.request.put(`/api/core-platform/v1/apps/${marketing?.id}/modules/reports`, {
      data: { enabled: true },
      headers,
    });
    expect(enable.status()).toBe(429);
    expect(await enable.json()).toMatchObject({ error: "limit", code: "app-limit" });
    const invite = await page.request.post("/api/core-platform/v1/org/invitations", {
      data: {
        emails: [`reports-${Date.now()}@example.com`],
        roles: [{ roleId: builtInRoleId("reports:viewer"), appId: null }],
      },
      headers,
    });
    expect(invite.status()).toBe(201);
  });
});

test.describe("US7: the org's plan and modules", () => {
  test("Settings › Organization shows each module's stage and end date to a member, and no seat holders", async ({
    page,
  }) => {
    await insertDemoKey(-5, { edition: "pro" });
    await grantDemo({ module: "compliance", endsInDays: -90 });
    await signInFast(page, "notesViewerInSales");
    await page.goto("/demo/settings/organization");
    await expect(page.getByTestId("org-plan")).toHaveText("Pro");
    const modules = page.getByTestId("org-licensed-modules");
    await expect(modules.locator("[data-module=reports]")).toContainText("Grace period");
    await expect(modules.locator("[data-module=compliance]")).toContainText("Locked");
    await expect(page.getByText(/seat/i)).toHaveCount(0);
  });
});
