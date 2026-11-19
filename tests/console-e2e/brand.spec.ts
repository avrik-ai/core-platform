/**
 * User Story 5 (feature 007, task T061, quickstart scenarios 17 and 18, SC-007): every element of the console's brand
 * appears where the brand table places it, the platform's default brand appears nowhere, and an org's accent applies to
 * that org only. The second-brand test runs with CONSOLE_BRAND=second.
 */

import { BASE_URL, demoOrgId, expect, signInFast, sql, test } from "./support";
import { readFileSync } from "node:fs";

const second = process.env.CONSOLE_BRAND === "second";
const brandName = second ? "Second Product" : "Example Console";

function mailsTo(address: string): { subject: string; text: string; html?: string }[] {
  const file = process.env.CORE_PLATFORM_MAIL_FILE ?? "";
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { to: string; subject: string; text: string; html?: string })
    .filter((mail) => mail.to === address);
}

test("the platform's default brand appears nowhere the console's brand is set (SC-007)", async ({ page }) => {
  await page.goto("/sign-in");
  await expect(page).toHaveTitle(brandName);
  expect(await page.content()).not.toContain("core-platform</");
  await expect(page.getByText(brandName).first()).toBeVisible();

  await signInFast(page, "owner");
  for (const address of ["/demo/sales/home", "/demo/settings/profile", "/demo/admin/org/users"]) {
    await page.goto(address);
    await expect(page).toHaveTitle(new RegExp(`· ${brandName}$`));
    await expect(page.locator("[data-sidebar=sidebar]").getByRole("img", { name: brandName }).first()).toBeVisible();
  }

  const invitee = `brand-${Date.now()}@example.com`;
  // A request from a page names the page's org (feature 013).
  const response = await page.request.post("/api/core-platform/v1/org/invitations", {
    data: { emails: [invitee], roles: [] },
    headers: { origin: BASE_URL, "x-core-platform-org": await demoOrgId() },
  });
  expect(response.status(), await response.text()).toBeLessThan(300);
  await expect.poll(() => mailsTo(invitee).length).toBeGreaterThan(0);
  const [mail] = mailsTo(invitee);
  expect(mail?.subject).toContain(brandName);
  expect(`${mail?.subject} ${mail?.text}`).not.toContain("— core-platform");
});

test("the second brand's name, tagline, favicon, fonts, theme and links are everywhere", async ({ page }) => {
  test.skip(!second, "runs with CONSOLE_BRAND=second");
  await page.goto("/sign-in");
  await expect(page.getByText("A second brand for the console tests")).toBeVisible();
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", /second-mark\.svg/);
  await expect(page.getByRole("navigation", { name: "Legal" }).getByRole("link", { name: "Terms" })).toHaveAttribute(
    "href",
    "https://example.com/second/terms",
  );
  const font = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  expect(font.toLowerCase()).toContain("geist");
  const primary = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--primary"));
  expect(primary.trim()).toBe("#15803d");

  await signInFast(page, "owner");
  await page.goto("/demo/sales/home");
  await expect(page).toHaveTitle("Overview · Sales · Second Product");
  await page.locator("[data-sidebar=footer]").getByRole("button").first().click();
  await expect(page.getByRole("menuitem", { name: "Documentation" })).toHaveAttribute(
    "href",
    "https://example.com/second/docs",
  );
});

test("an org's accent applies to that org's members only, after switching org too (FR-031)", async ({ browser }) => {
  test.skip(second, "the second brand doesn't allow org customization");
  const [demo] = await sql<{ id: string }>("select id from core_platform.orgs where slug = 'demo'");
  await sql("update core_platform.orgs set accent_color = '#1d4ed8' where id = $1", [demo?.id]);
  try {
    const page = await (await browser.newContext()).newPage();
    await signInFast(page, "otherOrg");
    const orgs = (
      (await (await page.request.get("/api/core-platform/v1/me/orgs")).json()) as {
        items: { id: string; slug: string }[];
      }
    ).items;
    const switchTo = (slug: string) =>
      page.request.post("/api/auth/core-platform/switch-org", {
        data: { orgId: orgs.find((org) => org.slug === slug)?.id },
        headers: { origin: BASE_URL },
      });
    await switchTo("demo");
    await page.goto("/demo/sales/notes/notes");
    await expect(page.locator("style[data-org-accent]")).toHaveCount(1);
    const primary = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--primary"));
    expect(primary.trim()).toBe("#1d4ed8");

    await switchTo("other");
    await page.goto("/other/settings/profile");
    await expect(page.locator("style[data-org-accent]")).toHaveCount(0);
  } finally {
    await sql("update core_platform.orgs set accent_color = null where id = $1", [demo?.id]);
  }
});

test("Admin › General refuses an accent that fails contrast", async ({ page }) => {
  test.skip(second, "the second brand doesn't allow org customization");
  await signInFast(page, "owner");
  await page.goto("/demo/admin/general");
  await page.getByLabel("Accent color").fill("#ffff00");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/doesn't stand out enough/)).toBeVisible();
});
