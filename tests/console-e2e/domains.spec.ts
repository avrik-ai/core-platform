/**
 * Admin › Organization › Domains and requiring single sign-on: add a domain and see the TXT record to
 * create, verify it, require single sign-on for it and lift it, and see "taken" for a domain another org holds,
 * without the other org's name.
 */
import { axe, connectDomain, expect, grantDemoRole, oidcSignIn, publishTxt, signInFast, sql, test } from "./support";

const DOMAINS = `/demo/admin/org/domains`;
const SSO = `/demo/admin/security/sso`;

test("adds a domain, shows its TXT record, and verifies it", async ({ page }) => {
  await signInFast(page, "owner");
  await page.goto(DOMAINS);
  await page.getByLabel("Domain", { exact: true }).fill("Verify.Example.test");
  await page.getByRole("button", { name: "Add domain" }).click();
  const row = page.locator('[data-domain="verify.example.test"]');
  await expect(row.getByText("Not verified")).toBeVisible();
  const record = row.getByTestId("txt-record");
  await expect(record).toContainText("_core-platform-verification.verify.example.test");
  const value = (await record.locator("code").nth(1).textContent()) ?? "";
  expect(value).toMatch(/^core-platform-verification=/);
  publishTxt("_core-platform-verification.verify.example.test", value);
  await row.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(row.getByText("Verified", { exact: true })).toBeVisible();
});

test("requires single sign-on for a domain, then lifts it", async ({ page }) => {
  const domain = "required.example.test";
  await signInFast(page, "owner");
  await connectDomain(page.request, { domain, providerId: "required-oidc", protocol: "oidc" });
  const owner = `owner@${domain}`;
  await oidcSignIn(page, owner);
  await grantDemoRole(owner, "platform:org-admin");
  await page.goto(SSO);
  await page.getByRole("tab", { name: "Domains" }).click();
  const toggle = page
    .getByRole("switch", { name: "Require single sign-on" })
    .and(page.locator(`#require-${domain.replaceAll(".", "\\.")}`));
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.goto(DOMAINS);
  await expect(page.locator(`[data-domain="${domain}"]`).getByText("Single sign-on required")).toBeVisible();
  await page.goto(SSO);
  await page.getByRole("tab", { name: "Domains" }).click();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
});

test("shows taken for a domain another org holds, naming no org", async ({ page }) => {
  const [other] = await sql<{ id: string }>(
    "insert into core_platform.orgs (id, name, slug) values (gen_random_uuid(), 'Rival Holdings', $1) returning id",
    [`rival-${Date.now()}`],
  );
  await sql(
    // Verified: a domain another org has only claimed isn't held.
    "insert into core_platform.org_domains (id, org_id, domain, verification_token, verified_at) values (gen_random_uuid(), $1, 'held.example.test', 'core-platform-verification=held-by-another-org', now())",
    [other?.id],
  );
  await signInFast(page, "owner");
  await page.goto(DOMAINS);
  await page.getByLabel("Domain", { exact: true }).fill("held.example.test");
  await page.getByRole("button", { name: "Add domain" }).click();
  await expect(page.getByText("Another organization holds this domain.")).toBeVisible();
  await expect(page.getByText("Rival Holdings")).toHaveCount(0);
});

// WCAG 2.2 AA, in light and dark mode.
for (const mode of ["light", "dark"] as const) {
  test(`has no accessibility violations in ${mode} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: mode });
    await signInFast(page, "owner");
    await page.goto(DOMAINS);
    await expect(page.getByRole("button", { name: "Add domain" })).toBeVisible();
    await axe(page);
  });
}
