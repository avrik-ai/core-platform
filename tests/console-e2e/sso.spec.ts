/**
 * Admin › Security › Single sign-on and SCIM: an Org Admin adds an OIDC connection to the local
 * identity provider, tests it, edits it, and can't remove the last connection for a domain that requires single
 * sign-on; and creates a SCIM token, shown once, then revokes it. The loading, empty and error states
 * show.
 */
import {
  api,
  axe,
  expect,
  grantDemoRole,
  identityProviders,
  oidcSignIn,
  signInFast,
  test,
  verifyDomain,
} from "./support";

const PAGE = `/demo/admin/security/sso`;
const DOMAIN = "connect.example.test";
/** This browser's connection: each browser project adds its own, in the org the specs share. */
const connection = () => `local-${test.info().project.name}`;
/** The connection's row: other specs share the org and may add connections of their own. */
const connectionRow = (page: import("@playwright/test").Page) =>
  page.getByRole("row").filter({ hasText: connection() });

test.describe.configure({ mode: "serial" });

test("shows the loading, error and empty states", async ({ page }) => {
  await signInFast(page, "owner");
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await page.route("**/api/core-platform/v1/org/sso/providers", async (route) => {
    await held;
    await route.fulfill({ status: 500, json: { error: "internal", message: "The console failed." } });
  });
  await page.goto(PAGE);
  await expect(page.getByText("Loading the connections")).toBeVisible();
  release();
  await expect(page.getByText("Couldn't load this")).toBeVisible();
  // Other specs share the org, so the empty list is answered here.
  await page.unroute("**/api/core-platform/v1/org/sso/providers");
  await page.route("**/api/core-platform/v1/org/sso/providers", (route) => route.fulfill({ json: { items: [] } }));
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("No connections yet")).toBeVisible();
});

test("adds an OIDC connection, tests it and sees each check @cross-browser", async ({ page }) => {
  await signInFast(page, "owner");
  await verifyDomain(page.request, DOMAIN);
  await page.goto(PAGE);
  await page.getByRole("button", { name: "Add connection" }).click();
  await page.getByLabel("Name", { exact: true }).fill(connection());
  await page.getByRole("textbox", { name: "Domains", exact: true }).fill(DOMAIN);
  await page.getByLabel("Issuer", { exact: true }).fill(identityProviders().oidc);
  await page.getByLabel("Client ID", { exact: true }).fill("console-e2e");
  await page.getByLabel("Client secret", { exact: true }).fill("e2e-client-secret");
  await page.getByRole("button", { name: "Add connection" }).click();
  await expect(connectionRow(page)).toBeVisible();
  await connectionRow(page).getByRole("button", { name: "Test" }).click();
  const result = page.getByTestId("connection-test");
  await expect(result).toContainText("the test passed");
  for (const check of ["discovery", "issuer", "keys"])
    await expect(result.locator(`[data-check="${check}"]`)).toBeVisible();
});

test("edits a connection, and says when it changed since it was opened", async ({ page }) => {
  await signInFast(page, "owner");
  await page.goto(PAGE);
  await connectionRow(page).getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Client ID", { exact: true }).fill("renamed-client");
  await page.getByRole("button", { name: "Save connection" }).click();
  await expect(page.getByRole("button", { name: "Add connection" })).toBeVisible();

  await connectionRow(page).getByRole("button", { name: "Edit" }).click();
  // Someone else changes it meanwhile.
  const listed = (await (await api(page.request, "GET", "/org/sso/providers")).json()) as {
    items: { id: string; base: string }[];
  };
  const current = listed.items.find((item) => item.id === connection());
  const changed = await api(page.request, "PUT", `/org/sso/providers/${connection()}`, {
    domains: [DOMAIN],
    base: current?.base,
    kind: "oidc",
    config: { issuer: identityProviders().oidc, clientId: "changed-elsewhere" },
  });
  expect(changed.status()).toBe(200);
  await page.getByLabel("Client ID", { exact: true }).fill("my-change");
  await page.getByRole("button", { name: "Save connection" }).click();
  await expect(page.getByText("changed since you opened it")).toBeVisible();
});

test("creates a SCIM token, sees it once with the base URL, and revokes it", async ({ page }) => {
  // The domain the connection specs verified lets the org create a token.
  const name = `IdP ${test.info().project.name}`;
  const row = () => page.getByRole("row").filter({ hasText: name });
  await signInFast(page, "owner");
  await page.goto(PAGE);
  await page.getByRole("tab", { name: "SCIM" }).click();
  await page.getByLabel("New token for").fill(name);
  await page.getByRole("button", { name: "Create token" }).click();
  const shown = page.getByTestId("scim-token");
  await expect(shown).toContainText(/scim_[a-z0-9]{8}_[A-Za-z0-9]{32}/);
  await expect(shown).toContainText("/api/core-platform/v1/scim/v2");
  await expect(row()).toBeVisible();
  await page.reload();
  await page.getByRole("tab", { name: "SCIM" }).click();
  await expect(row()).toBeVisible();
  await expect(page.getByTestId("scim-token")).toHaveCount(0);
  await page.getByRole("button", { name: `Revoke ${name}` }).click();
  await expect(row().getByText("Revoked")).toBeVisible();
});

test("can't remove the last connection for a domain that requires single sign-on", async ({ page }) => {
  const owner = `owner@${DOMAIN}`;
  await oidcSignIn(page, owner);
  await grantDemoRole(owner, "platform:org-admin");
  const required = await api(page.request, "PUT", `/org/domains/${DOMAIN}/sso-required`, { required: true });
  expect(required.status(), await required.text()).toBe(204);
  await page.goto(PAGE);
  await page.getByRole("button", { name: `Remove ${connection()}` }).click();
  await expect(page.getByText("this is its only connection", { exact: false })).toBeVisible();
  await expect(connectionRow(page)).toBeVisible();
  // Lifting it again leaves the next specs a plain org.
  expect((await api(page.request, "PUT", `/org/domains/${DOMAIN}/sso-required`, { required: false })).status()).toBe(
    204,
  );
});

// WCAG 2.2 AA on both tabs, in light and dark mode.
for (const mode of ["light", "dark"] as const) {
  test(`has no accessibility violations in ${mode} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: mode });
    await signInFast(page, "owner");
    await page.goto(PAGE);
    await expect(page.getByRole("button", { name: "Add connection" })).toBeVisible();
    await expect(page.getByText("Loading the connections")).toHaveCount(0);
    await axe(page);
    await page.getByRole("tab", { name: "SCIM" }).click();
    await expect(page.getByRole("button", { name: "Create token" })).toBeVisible();
    await axe(page);
  });
}
