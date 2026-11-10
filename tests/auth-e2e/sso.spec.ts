/** US6 through the screens: signing in with SSO, and an SSO-required domain (FR-015, FR-016, FR-035). */
import { expect } from "@playwright/test";
import { OAuth2Server } from "oauth2-mock-server";

import { IDP_PORT } from "./playwright.config";
import { expectAccessible, PASSWORD, signIn, sql, test } from "./support";

const idp = new OAuth2Server();
let claims: Record<string, unknown> = {};

test.beforeAll(async () => {
  await idp.issuer.keys.generate("RS256");
  // An explicit address, because `localhost` resolves to IPv4 or IPv6 first depending on the machine. The issuer is
  // set too, since the mock would otherwise name itself after its host.
  idp.issuer.url = `http://127.0.0.1:${IDP_PORT}`;
  await idp.start(IDP_PORT, "127.0.0.1");
  idp.service.on("beforeTokenSigning", (token) => Object.assign(token.payload, claims));
  idp.service.on("beforeUserinfo", (userInfo) => Object.assign(userInfo.body, claims));
});
test.afterAll(() => idp.stop());

/** An org with a verified domain and an OIDC connection to the mock identity provider. */
async function ssoOrg(name: string, options: { required?: boolean } = {}) {
  const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const domain = `${name}-${suffix}.example.com`;
  const providerId = `${name}-${suffix}`;
  const issuer = `http://127.0.0.1:${IDP_PORT}`;
  const [org] = await sql<{ id: string }>(
    "insert into core_platform.orgs (id, name, slug) values (gen_random_uuid(), $1, $2) returning id",
    [name, `${name}-${suffix}`],
  );
  await sql(
    `insert into core_platform.org_domains (id, org_id, domain, verification_token, verified_at, sso_required)
     values (gen_random_uuid(), $1, $2, 'token-0000000000000000', now(), $3)`,
    [org?.id, domain, Boolean(options.required)],
  );
  await sql(
    `insert into core_platform.sso_providers (id, provider_id, org_id, issuer, domain, oidc_config, domain_verified)
     values (gen_random_uuid(), $1, $2, $3, $4, $5, true)`,
    [
      providerId,
      org?.id,
      issuer,
      domain,
      JSON.stringify({
        issuer,
        clientId: "core-platform",
        clientSecret: "secret",
        pkce: true,
        scopes: ["openid", "email", "profile"],
        discoveryEndpoint: `${issuer}/.well-known/openid-configuration`,
        authorizationEndpoint: `${issuer}/authorize`,
        tokenEndpoint: `${issuer}/token`,
        jwksEndpoint: `${issuer}/jwks`,
        userInfoEndpoint: `${issuer}/userinfo`,
      }),
    ],
  );
  return { domain, providerId };
}

test("signs in through the organization's identity provider, starting from a work email @cross-browser", async ({
  page,
}) => {
  const { domain } = await ssoOrg("oidc");
  const email = `person@${domain}`;
  claims = { sub: `sub-${email}`, email, email_verified: true, name: "SSO Person" };
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Sign in with SSO" }).click();
  await page.getByLabel("Work email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Continue with SSO" }).click();
  await expect(page.getByTestId("identity")).toHaveText(email);
});

test("sends a password sign-in for an SSO-required domain to SSO", async ({ page }) => {
  const { domain } = await ssoOrg("required", { required: true });
  const email = `required@${domain}`;
  claims = { sub: `sub-${email}`, email, email_verified: true, name: "Required Person" };
  await page.goto("/sign-in");
  await signIn(page, email, PASSWORD);
  await expect(page.getByText("Your organization requires single sign-on.")).toBeVisible();
  await expect(page.getByLabel("Work email", { exact: true })).toHaveValue(email);
  await page.getByRole("button", { name: "Continue with SSO" }).click();
  await expect(page.getByTestId("identity")).toHaveText(email);
});

test("explains an email with no SSO connection", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Sign in with SSO" }).click();
  await page.getByLabel("Work email", { exact: true }).fill("nobody@no-sso.example.com");
  await page.getByRole("button", { name: "Continue with SSO" }).click();
  await expect(page.locator('[data-slot="alert"]')).toContainText("no single sign-on");
});

for (const mode of ["light", "dark"] as const) {
  test(`the SSO screen has no WCAG 2.2 AA violations in ${mode} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: mode });
    await page.goto("/sign-in");
    await page.getByRole("button", { name: "Sign in with SSO" }).click();
    await expect(page.getByLabel("Work email", { exact: true })).toBeVisible();
    await expectAccessible(page);
  });
}
