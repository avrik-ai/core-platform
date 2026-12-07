/**
 * Single sign-on from the sign-in screen: people sign in through the local OIDC and SAML identity
 * providers with "Sign in with single sign-on", and once single sign-on is required for a domain, password sign-in
 * for it sends them to their identity provider instead.
 */
import {
  api,
  BASE_URL,
  connectDomain,
  expect,
  grantDemoRole,
  identityProviders,
  signInFast,
  sql,
  startSingleSignOn,
  test,
} from "./support";

const OIDC_DOMAIN = "oidc.example.test";
const SAML_DOMAIN = "saml.example.test";

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signInFast(page, "owner");
  await connectDomain(page.request, { domain: OIDC_DOMAIN, providerId: "local-oidc", protocol: "oidc" });
  await connectDomain(page.request, { domain: SAML_DOMAIN, providerId: "local-saml", protocol: "saml" });
  await context.close();
});

test("signs in through OIDC, joining the org with no roles @cross-browser", async ({ page }) => {
  const email = `grace-${test.info().project.name}@${OIDC_DOMAIN}`;
  await startSingleSignOn(page, email);
  await expect(page).toHaveURL(/\/demo(\/|$)/);
  const [member] = await sql<{ roles: string }>(
    `select count(r.id)::text as roles from core_platform.users u
     join core_platform.org_members m on m.user_id = u.id
     left join core_platform.role_assignments r on r.user_id = u.id
     where u.email = $1 group by u.id`,
    [email],
  );
  expect(member?.roles).toBe("0");
});

test("signs in through SAML on the identity provider's page", async ({ page }) => {
  const email = `ada@${SAML_DOMAIN}`;
  await startSingleSignOn(page, email);
  await page.waitForURL((url) => url.origin === identityProviders().saml);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/demo(\/|$)/);
});

test("refuses password sign-in for a domain that requires single sign-on", async ({ page }) => {
  // An Org Admin who signed in through the org's identity provider requires it.
  const owner = `owner@${OIDC_DOMAIN}`;
  await startSingleSignOn(page, owner);
  await expect(page).toHaveURL(/\/demo(\/|$)/);
  await grantDemoRole(owner, "platform:org-admin");
  const required = await api(page.request, "PUT", `/org/domains/${OIDC_DOMAIN}/sso-required`, { required: true });
  expect(required.status(), await required.text()).toBe(204);

  // Someone else, in a browser of their own, tries a password for the domain.
  const other = await page.context().browser()?.newContext({ baseURL: BASE_URL });
  if (!other) throw new Error("No browser");
  const visitor = await other.newPage();
  await visitor.goto("/sign-in");
  await visitor.getByLabel("Email address", { exact: true }).fill(`someone@${OIDC_DOMAIN}`);
  await visitor.getByLabel("Password", { exact: true }).fill("a password that won't be checked");
  await visitor.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(visitor.getByText("Your organization requires single sign-on.", { exact: false })).toBeVisible();
  await expect(visitor.getByLabel("Work email")).toBeVisible();
  await other.close();

  // Lifted again, so the org's password admin can set up the other browsers' runs.
  const lifted = await api(page.request, "PUT", `/org/domains/${OIDC_DOMAIN}/sso-required`, { required: false });
  expect(lifted.status()).toBe(204);
});
