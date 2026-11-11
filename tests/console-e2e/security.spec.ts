/**
 * User Story 6 (feature 007, task T068, quickstart scenarios 19 to 23): Org tenant, and single sign-on and SCIM,
 * through the screens. oauth2-mock-server is the OIDC identity provider, as in feature 003's sso.spec.ts. Domains are
 * marked verified in the database after the pending state is checked, as feature 003's tests do.
 */
import { OAuth2Server } from "oauth2-mock-server";

import { IDP_PORT } from "./playwright.config";
import { axe, BASE_URL, expect, signInFast, sql, test } from "./support";

const idp = new OAuth2Server();
const issuer = `http://127.0.0.1:${IDP_PORT}`;

test.beforeAll(async () => {
  await idp.issuer.keys.generate("RS256");
  idp.issuer.url = issuer;
  await idp.start(IDP_PORT, "127.0.0.1");
});
test.afterAll(async () => {
  // Never leave Demo requiring single sign-on for the other spec files.
  await sql("update core_platform.org_domains set sso_required = false where domain = $1", [domain]);
  await sql("delete from core_platform.sso_providers where provider_id = 'mock-idp'");
  await sql("delete from core_platform.org_domains where domain = $1", [domain]);
  await idp.stop();
});

/**
 * Marks the owner's sessions as signed in through the mock identity provider, as an SSO sign-in would (feature 003
 * requires that of every member once single sign-on is required; the console refuses to require it otherwise).
 */
const viaSso = () =>
  sql(
    "update core_platform.sessions set sso_provider_id = 'mock-idp' where user_id = (select id from core_platform.users where email = 'admin@example.com')",
  );

test.describe.configure({ mode: "serial" });

const domain = `tenant-${Date.now()}.example.test`;

test("Org tenant shows the org and its owners, and adds and verifies a domain", async ({ page }) => {
  await signInFast(page, "owner");
  await page.goto("/demo/admin/org/tenant");
  const screen = page.getByTestId("org-tenant-screen");
  await expect(screen.getByText("Demo Admin")).toBeVisible();
  await screen.getByLabel("Add a domain").fill(domain);
  await screen.getByRole("button", { name: "Add domain" }).click();
  await expect(screen.getByText(`TXT _core-platform-verification.${domain}`)).toBeVisible();
  await screen.getByRole("button", { name: "Verify" }).click();
  await expect(screen.getByText(/wasn't found yet/)).toBeVisible();

  await sql("update core_platform.org_domains set verified_at = now() where domain = $1", [domain]);
  await page.reload();
  await expect(page.getByTestId("org-tenant-screen").getByText("Verified")).toBeVisible();

  const [other] = await sql<{ id: string }>("select id from core_platform.orgs where slug = 'other'");
  const response = await page.request.post("/api/core-platform/v1/org/domains", {
    data: { domain },
    headers: { origin: BASE_URL },
  });
  expect(response.status()).toBe(201);
  expect(other).toBeTruthy();
});

test("connects the identity provider, tests it, and requires single sign-on for the domain", async ({ page }) => {
  await signInFast(page, "owner");
  await page.goto("/demo/admin/security/sso");
  const screen = page.getByTestId("single-sign-on-screen");
  await screen.getByRole("button", { name: "Add connection" }).click();
  await screen.locator("#sso-id").fill("mock-idp");
  await screen.locator("#sso-domains").fill(domain);
  await screen.locator("#sso-issuer").fill(issuer);
  await screen.locator("#sso-client-id").fill("core-platform");
  await screen.locator("#sso-client-secret").fill("secret");
  await screen.getByRole("button", { name: "Add connection" }).click();
  await expect(screen.getByRole("cell", { name: /mock-idp/ }).first()).toBeVisible();

  await screen.getByRole("button", { name: "Test" }).click();
  await expect(screen.getByTestId("connection-test")).toContainText("the test passed");

  await screen.getByRole("tab", { name: "Domains" }).click();
  await screen.getByRole("switch").first().click();
  await expect(screen.getByText(/Sign in through the organization's identity provider first/)).toBeVisible();

  await viaSso();
  await screen.getByRole("switch").first().click();
  await expect
    .poll(
      async () =>
        (
          await sql<{ sso_required: boolean }>("select sso_required from core_platform.org_domains where domain = $1", [
            domain,
          ])
        )[0]?.sso_required,
    )
    .toBe(true);
});

test("refuses lockouts: removing a required domain or its only connection, or requiring with a broken connection", async ({
  page,
}) => {
  await signInFast(page, "owner");
  await viaSso();
  await page.goto("/demo/admin/org/tenant");
  await page.getByRole("button", { name: `Remove ${domain}` }).click();
  await expect(page.getByText(/Stop requiring it first/)).toBeVisible();

  await page.goto("/demo/admin/security/sso");
  const screen = page.getByTestId("single-sign-on-screen");
  await screen.getByRole("button", { name: "Remove mock-idp" }).click();
  await expect(screen.getByText(/only connection/)).toBeVisible();

  await screen.getByRole("tab", { name: "Domains" }).click();
  await screen.getByRole("switch").first().click();
  await expect
    .poll(
      async () =>
        (
          await sql<{ sso_required: boolean }>("select sso_required from core_platform.org_domains where domain = $1", [
            domain,
          ])
        )[0]?.sso_required,
    )
    .toBe(false);
  await idp.stop();
  try {
    await screen.getByRole("switch").first().click();
    await expect(screen.getByText(/couldn.t be read/).first()).toBeVisible();
  } finally {
    await idp.start(IDP_PORT, "127.0.0.1");
  }
});

test("creates a SCIM token shown once, shows its last sync, and refuses it after revoking", async ({ page }) => {
  await signInFast(page, "securityAdmin");
  await page.goto("/demo/admin/security/sso");
  const screen = page.getByTestId("single-sign-on-screen");
  await screen.getByRole("tab", { name: "SCIM" }).click();
  await screen.getByLabel("New token for").fill("Test client");
  await screen.getByRole("button", { name: "Create token" }).click();
  const token = (await screen.getByTestId("scim-token").locator(".font-mono").textContent())?.trim() ?? "";
  expect(token).toMatch(/^scim_/);

  const scim = (auth: string) =>
    page.request.get("/api/core-platform/v1/scim/v2/Users", { headers: { authorization: `Bearer ${auth}` } });
  expect((await scim(token)).status()).toBe(200);
  await page.reload();
  await page.getByRole("tab", { name: "SCIM" }).click();
  await expect(page.getByRole("row", { name: /Test client/ })).not.toContainText("Never");

  await page.getByRole("button", { name: "Revoke Test client" }).click();
  await expect(page.getByRole("row", { name: /Test client/ })).toContainText("Revoked");
  expect((await scim(token)).status()).toBe(401);
});

test("Org tenant is not found for a Security Admin, and both screens pass accessibility checks", async ({ page }) => {
  await signInFast(page, "securityAdmin");
  expect((await page.goto("/demo/admin/org/tenant"))?.status()).toBe(404);
  await page.goto("/demo/admin/security/sso");
  await expect(page.getByTestId("single-sign-on-screen")).toBeVisible();
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await axe(page);
  }
  await page.context().clearCookies();
  await signInFast(page, "owner");
  await page.goto("/demo/admin/org/tenant");
  await expect(page.getByTestId("org-tenant-screen")).toBeVisible();
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await axe(page);
  }
});
